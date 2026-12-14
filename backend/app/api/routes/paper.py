"""Paper trading API — SIMULATED ONLY. No brokerage connectivity exists."""

from datetime import timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel

from app.api.deps import CurrentUser, DbSession, rate_limit
from app.core.config import get_settings
from app.core.exceptions import ValidationFailedError
from app.database.base import utcnow
from app.market_data.service import MarketDataService
from app.models.enums import OrderStatus
from app.models.paper import PaperPortfolio, SimulatedOrder
from app.paper_trading import correlation as corr_mod
from app.paper_trading.service import QTY_EPSILON, PaperTradingService
from app.schemas.market import AssetOut
from app.schemas.paper import (
    OrderAmend,
    OrderCreate,
    OrderOut,
    PnlCalendar,
    PnlDay,
    PortfolioOut,
    PositionOut,
    ProtectPosition,
    RiskLimits,
    SnapshotOut,
    TradeOut,
)
from app.services.audit import audit
from app.services.export import csv_response, safe_filename

router = APIRouter(prefix="/paper", tags=["paper-trading"])


def portfolio_out(summary: dict, svc: PaperTradingService, stops: list[SimulatedOrder]) -> PortfolioOut:
    pf = summary["portfolio"]
    settings = get_settings()
    equity = summary["equity"] or 1.0
    risks = {v.position.id: svc.stop_risk(v, stops) for v in summary["positions"]}
    open_risk = sum(r.risk or 0.0 for r in risks.values())
    return PortfolioOut(
        id=pf.id,
        name=pf.name,
        starting_balance=pf.starting_balance,
        cash_balance=pf.cash_balance,
        reserved_cash=summary["reserved_cash"],
        short_liability=summary["short_liability"],
        available_cash=summary["available_cash"],
        positions_value=summary["positions_value"],
        equity=summary["equity"],
        realized_pnl=pf.realized_pnl,
        unrealized_pnl=summary["unrealized_pnl"],
        total_pnl=summary["total_pnl"],
        total_return_pct=summary["total_return_pct"],
        daily_pnl=summary["daily_pnl"],
        daily_pnl_pct=summary["daily_pnl_pct"],
        total_fees=pf.total_fees,
        risk_limits=RiskLimits(
            max_position_pct=pf.max_position_pct,
            max_open_positions=pf.max_open_positions,
            daily_loss_limit_pct=pf.daily_loss_limit_pct,
            allow_short=pf.allow_short,
            require_stop_loss=pf.require_stop_loss,
            max_risk_per_trade_pct=pf.max_risk_per_trade_pct,
            max_open_risk_pct=pf.max_open_risk_pct,
            drawdown_alert_pct=pf.drawdown_alert_pct,
        ),
        positions=[
            PositionOut(
                id=v.position.id,
                asset=AssetOut.model_validate(v.position.asset),
                side="short" if v.is_short else "long",
                quantity=v.position.quantity,
                avg_entry_price=v.position.avg_entry_price,
                current_price=v.price,
                market_value=v.market_value,
                unrealized_pnl=v.unrealized_pnl,
                unrealized_pnl_pct=(v.price / v.position.avg_entry_price - 1) * 100 * (-1 if v.is_short else 1)
                if v.price is not None and v.position.avg_entry_price
                else None,
                realized_pnl=v.position.realized_pnl,
                allocation_pct=abs(v.market_value) / equity * 100,
                opened_at=v.position.opened_at,
                stop_price=risks[v.position.id].stop_price,
                risk_to_stop=risks[v.position.id].risk,
                unprotected_qty=risks[v.position.id].unprotected_qty,
            )
            for v in summary["positions"]
        ],
        prices_complete=summary["prices_complete"],
        open_risk=open_risk,
        open_risk_pct=open_risk / equity * 100,
        unprotected_positions=sum(1 for r in risks.values() if r.unprotected_qty > QTY_EPSILON),
        fee_bps=settings.paper_fee_bps,
        slippage_bps=settings.paper_slippage_bps,
    )


async def _portfolio_response(svc: PaperTradingService, pf: PaperPortfolio) -> PortfolioOut:
    return portfolio_out(await svc.summary(pf), svc, await svc.open_stops(pf))


async def _service_and_portfolio(db, user_id: int, lock: bool = False):  # type: ignore[no-untyped-def]
    svc = PaperTradingService(db)
    pf = await svc.get_or_create_portfolio(user_id, lock=lock)
    return svc, pf


@router.get("/portfolio", response_model=PortfolioOut)
async def get_portfolio(user: CurrentUser, db: DbSession) -> PortfolioOut:
    # Matching resting orders mutates cash/positions, so take the same row lock as order placement.
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    await svc.process_open_orders(pf)
    await svc.record_snapshot(pf)
    return await _portfolio_response(svc, pf)


@router.put("/portfolio/risk-limits", response_model=PortfolioOut)
async def update_risk_limits(body: RiskLimits, user: CurrentUser, db: DbSession) -> PortfolioOut:
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    pf.max_position_pct = body.max_position_pct
    pf.max_open_positions = body.max_open_positions
    pf.daily_loss_limit_pct = body.daily_loss_limit_pct
    if not body.allow_short and any(p.quantity < 0 for p in pf.positions):
        raise ValidationFailedError("Cover your open shorts before turning short selling off")
    pf.allow_short = body.allow_short
    pf.require_stop_loss = body.require_stop_loss
    pf.max_risk_per_trade_pct = body.max_risk_per_trade_pct
    pf.max_open_risk_pct = body.max_open_risk_pct
    if body.drawdown_alert_pct != pf.drawdown_alert_pct:
        pf.drawdown_alert_peak = None  # a new threshold applies to the drawdown as it is now
    pf.drawdown_alert_pct = body.drawdown_alert_pct
    await audit(db, "paper.risk_limits_updated", user_id=user.id, entity_type="portfolio", entity_id=pf.id, details=body.model_dump())
    return await _portfolio_response(svc, pf)


@router.post("/portfolio/reset", response_model=PortfolioOut)
async def reset_portfolio(user: CurrentUser, db: DbSession) -> PortfolioOut:
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    await svc.reset(pf)
    await audit(db, "paper.portfolio_reset", user_id=user.id, entity_type="portfolio", entity_id=pf.id)
    return await _portfolio_response(svc, pf)


class CloseEverythingOut(BaseModel):
    message: str
    cancelled_orders: int
    closed: list[OrderOut]  # the closing market orders, filled or rejected


@router.post("/close-everything", response_model=CloseEverythingOut, dependencies=[rate_limit("orders")])
async def close_everything(user: CurrentUser, db: DbSession) -> CloseEverythingOut:
    """Cancel every open order and close every position at market (simulated)."""
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    cancelled, closes = await svc.close_everything(pf)
    filled = [o for o in closes if o.status == OrderStatus.FILLED]
    rejected = [o for o in closes if o.status != OrderStatus.FILLED]
    await audit(db, "paper.closed_everything", user_id=user.id, entity_type="portfolio", entity_id=pf.id,
                details={"cancelled_orders": cancelled, "closed": [o.asset.symbol for o in filled],
                         "rejected": [o.asset.symbol for o in rejected]})  # fmt: skip
    parts = [f"Closed {len(filled)} position{'s' if len(filled) != 1 else ''}"] if closes else ["No positions were open"]
    if cancelled:
        parts.append(f"cancelled {cancelled} open order{'s' if cancelled != 1 else ''}")
    message = ", ".join(parts)
    if rejected:
        message += ". Could not close " + "; ".join(f"{o.asset.symbol}: {o.reject_reason}" for o in rejected)
    return CloseEverythingOut(message=message, cancelled_orders=cancelled, closed=[OrderOut.model_validate(o) for o in closes])


@router.post("/orders", response_model=OrderOut, status_code=201, dependencies=[rate_limit("orders")])
async def place_order(body: OrderCreate, user: CurrentUser, db: DbSession) -> object:
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    asset = await MarketDataService(db).get_asset(body.symbol)
    order = await svc.place_order(
        pf,
        asset,
        body.side,
        body.order_type,
        body.quantity,
        body.limit_price,
        stop_price=body.stop_price,
        trail_pct=body.trail_pct,
        bracket_stop_loss=body.stop_loss,
        bracket_take_profit=body.take_profit,
        reduce_only=body.reduce_only,
        enforce_trade_plan=True,
        expires_at=utcnow() + timedelta(hours=body.expires_in_hours) if body.expires_in_hours else None,
    )
    await audit(db, "paper.order_placed", user_id=user.id, entity_type="order", entity_id=order.id,
                details={"symbol": asset.symbol, "side": body.side.value, "type": body.order_type.value,
                         "quantity": body.quantity, "status": order.status.value})  # fmt: skip
    return order


@router.post("/positions/{symbol}/protect", response_model=list[OrderOut], status_code=201, dependencies=[rate_limit("orders")])
async def protect_position(symbol: str, body: ProtectPosition, user: CurrentUser, db: DbSession) -> object:
    """Attach a one-cancels-other stop-loss and take-profit to a position (simulated)."""
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    asset = await MarketDataService(db).get_asset(symbol)
    orders = await svc.protect_position(pf, asset, body.stop_loss, body.take_profit, body.trailing_stop_pct,
                                        body.partial_take_profit, body.partial_pct, body.breakeven_after_partial)  # fmt: skip
    await audit(db, "paper.position_protected", user_id=user.id, entity_type="portfolio", entity_id=pf.id,
                details={"symbol": asset.symbol, "stop_loss": body.stop_loss, "trailing_stop_pct": body.trailing_stop_pct,
                         "take_profit": body.take_profit, "partial_take_profit": body.partial_take_profit,
                         "partial_pct": body.partial_pct if body.partial_take_profit else None,
                         "statuses": [o.status.value for o in orders]})  # fmt: skip
    return orders


@router.get("/orders", response_model=list[OrderOut])
async def list_orders(
    user: CurrentUser,
    db: DbSession,
    status: OrderStatus | None = None,
    symbol: str | None = Query(None, max_length=32, description="Only this asset, e.g. BTC-USD"),
    limit: int = Query(100, ge=1, le=500),
) -> object:
    svc, pf = await _service_and_portfolio(db, user.id)
    return await svc.list_orders(pf, status, limit, symbol)


@router.post("/orders/{order_id}/cancel", response_model=OrderOut)
async def cancel_order(order_id: int, user: CurrentUser, db: DbSession) -> object:
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    order = await svc.cancel_order(pf, order_id)
    await audit(db, "paper.order_cancelled", user_id=user.id, entity_type="order", entity_id=order.id)
    return order


@router.patch("/orders/{order_id}", response_model=OrderOut)
async def amend_order(order_id: int, body: OrderAmend, user: CurrentUser, db: DbSession) -> object:
    """Change a resting order's quantity or prices (simulated), with the same checks as placing it."""
    fields = body.model_dump(exclude_none=True)
    if not fields:
        raise ValidationFailedError("Nothing to change: send a new quantity, limit price, stop price or trail")
    svc, pf = await _service_and_portfolio(db, user.id, lock=True)
    order, changes = await svc.amend_order(pf, order_id, **fields)
    if changes:
        await audit(db, "paper.order_amended", user_id=user.id, entity_type="order", entity_id=order.id,
                    details={k: {"from": a, "to": b} for k, (a, b) in changes.items()})  # fmt: skip
    return order


@router.get("/trades", response_model=list[TradeOut])
async def list_trades(
    user: CurrentUser,
    db: DbSession,
    limit: int = Query(100, ge=1, le=500),
    symbol: str | None = Query(None, max_length=32, description="Only this asset, e.g. BTC-USD"),
) -> object:
    svc, pf = await _service_and_portfolio(db, user.id)
    return await svc.list_trades(pf, limit, symbol)


@router.get("/history", response_model=list[SnapshotOut])
async def equity_history(user: CurrentUser, db: DbSession, limit: int = Query(1000, le=5000)) -> object:
    svc, pf = await _service_and_portfolio(db, user.id)
    return await svc.equity_history(pf, limit)


@router.get("/pnl-calendar", response_model=PnlCalendar)
async def pnl_calendar(user: CurrentUser, db: DbSession, tz: str = Query("UTC", max_length=64, description="IANA timezone, e.g. Europe/London")) -> PnlCalendar:
    """Realized P&L per day (simulated closing fills), grouped in your timezone."""
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValidationFailedError(f"Unknown timezone: {tz}") from exc
    svc, pf = await _service_and_portfolio(db, user.id)
    days = [PnlDay(**d) for d in await svc.pnl_by_day(pf, zone)]
    traded = [d for d in days if d.realized_pnl]
    return PnlCalendar(
        timezone=tz, days=days,
        green_days=sum(d.realized_pnl > 0 for d in days), red_days=sum(d.realized_pnl < 0 for d in days),
        best_day=max(traded, key=lambda d: d.realized_pnl) if traded and max(d.realized_pnl for d in traded) > 0 else None,
        worst_day=min(traded, key=lambda d: d.realized_pnl) if traded and min(d.realized_pnl for d in traded) < 0 else None,
    )  # fmt: skip


@router.get("/correlation", dependencies=[rate_limit("backtest", "compute_rate_limit_per_minute")])
async def holdings_correlation(user: CurrentUser, db: DbSession, days: int = Query(90, ge=30, le=365)) -> dict:
    """How the assets you hold moved together: correlation of daily returns over the last `days` days."""
    _, pf = await _service_and_portfolio(db, user.id)
    held = [p.asset for p in pf.positions if abs(p.quantity) > QTY_EPSILON]
    base = {"days": days, "min_days": corr_mod.MIN_DAYS, "symbols": [a.symbol for a in held]}
    if len(held) < 2:
        return base | {"note": "Hold at least two assets to compare how they move together."}
    returns, meta = await corr_mod.daily_returns(MarketDataService(db), held, days)
    if len(returns) < corr_mod.MIN_DAYS or returns.shape[1] < 2:
        return base | {"meta": meta, "days_used": len(returns),
                       "note": f"Only {len(returns)} days of prices shared by these assets; at least {corr_mod.MIN_DAYS} are needed."}  # fmt: skip
    first, last = returns.index[0], returns.index[-1]
    return base | corr_mod.correlation(returns) | {
        "meta": meta, "days_used": len(returns), "start": first.isoformat() if hasattr(first, "isoformat") else str(first),
        "end": last.isoformat() if hasattr(last, "isoformat") else str(last),
    }  # fmt: skip


@router.get("/analytics")
async def analytics(user: CurrentUser, db: DbSession) -> dict:
    svc, pf = await _service_and_portfolio(db, user.id)
    return await svc.analytics(pf)


EXPORT_LIMIT = 100_000


@router.get("/trades.csv")
async def export_trades(user: CurrentUser, db: DbSession) -> Response:
    svc, pf = await _service_and_portfolio(db, user.id)
    trades = await svc.list_trades(pf, EXPORT_LIMIT)
    header = ("executed_at", "symbol", "side", "quantity", "price", "fee", "realized_pnl", "order_id", "simulated")
    rows = ((t.executed_at, t.asset.symbol, t.side.value, t.quantity, t.price, t.fee, t.realized_pnl, t.order_id, True)
            for t in reversed(trades))  # fmt: skip
    return csv_response(safe_filename("paper", "trades"), header, rows)


@router.get("/history.csv")
async def export_history(user: CurrentUser, db: DbSession) -> Response:
    svc, pf = await _service_and_portfolio(db, user.id)
    snaps = await svc.equity_history(pf, EXPORT_LIMIT)
    header = ("time", "equity", "cash", "positions_value")
    return csv_response(safe_filename("paper", "equity"), header, ((s.ts, s.equity, s.cash, s.positions_value) for s in snaps))
