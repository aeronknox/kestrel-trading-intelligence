from collections import OrderedDict
from datetime import timedelta

import pandas as pd
from fastapi import APIRouter, Query, Response
from pydantic_core import to_json

from app.api.deps import CurrentUser, DbSession, rate_limit
from app.core.exceptions import AppError, PermissionDeniedError, ValidationFailedError
from app.indicators.technical import add_standard_indicators, candles_to_frame, columns_to_points, latest_snapshot
from app.market_data import return_stats as rs
from app.market_data import seasonality as seas
from app.market_data.providers.base import TIMEFRAMES
from app.market_data.service import MarketDataService
from app.models.enums import AssetClass
from app.paper_trading import correlation as corr_mod
from app.schemas.common import DataMeta
from app.schemas.market import (
    AssetOut,
    AssetWithTicker,
    CandlesResponse,
    CatalogEntry,
    MarketOverview,
    SentimentOut,
    TickerOut,
    TrackAssetRequest,
)
from app.services.audit import audit
from app.services.sentiment import compute_sentiment

router = APIRouter(prefix="/market", tags=["market"])

# Every viewer of a chart gets the same candles and indicators, so the serialized body is kept
# until any candle in the series changes (a new bar, a live price move or a revision). Stored
# as JSON bytes (about 150 KB for 300 bars), so the memo stays small and skips re-serializing.
CHART_MEMO_SIZE = 128
_chart_memo: OrderedDict[tuple, bytes] = OrderedDict()

INDICATOR_COLUMNS = [
    "sma_20", "sma_50", "sma_200", "ema_12", "ema_26", "rsi_14", "macd", "macd_signal", "macd_hist",
    "bb_upper", "bb_middle", "bb_lower", "volume_sma_20",
]  # fmt: skip


def _meta(svc: MarketDataService, stale: bool = False, fetched_at=None) -> DataMeta:  # type: ignore[no-untyped-def]
    p = svc.provider
    return DataMeta(source=p.name, is_sample=p.is_sample, attribution=p.attribution, stale=stale, fetched_at=fetched_at)


@router.get("/timeframes")
async def timeframes() -> dict:
    return {"timeframes": list(TIMEFRAMES)}


@router.get("/assets", response_model=list[AssetOut])
async def list_assets(
    db: DbSession, _: CurrentUser, q: str | None = Query(None, max_length=40), asset_class: AssetClass | None = None
) -> object:
    return await MarketDataService(db).list_assets(q, asset_class)


@router.get("/catalog", response_model=list[CatalogEntry])
async def search_catalog(db: DbSession, _: CurrentUser, q: str = Query(min_length=1, max_length=20)) -> object:
    """Search the provider's full product catalog (to start tracking new assets)."""
    return await MarketDataService(db).search_provider_catalog(q)


@router.post("/assets", response_model=AssetOut, status_code=201)
async def track_asset(body: TrackAssetRequest, db: DbSession, user: CurrentUser) -> object:
    if user.is_demo:
        # The tracked-asset list is shared: every addition adds backfill and streaming load for everyone.
        raise PermissionDeniedError("Tracking new assets isn't available in the demo. Create a free account to add assets.")
    asset = await MarketDataService(db).track_asset(body.symbol)
    await audit(db, "asset.tracked", user_id=user.id, entity_type="asset", entity_id=asset.id)
    return asset


@router.get("/overview", response_model=MarketOverview)
async def overview(db: DbSession, _: CurrentUser) -> MarketOverview:
    svc = MarketDataService(db)
    assets = await svc.list_assets()
    tickers = await svc.get_tickers(assets)
    return MarketOverview(
        assets=[
            AssetWithTicker(
                asset=AssetOut.model_validate(a),
                ticker=TickerOut(**t.to_dict()) if (t := tickers.get(a.symbol)) else None,
            )
            for a in assets
        ],
        meta=_meta(svc),
    )


@router.get("/assets/{symbol}/ticker", response_model=TickerOut)
async def ticker(symbol: str, db: DbSession, _: CurrentUser) -> TickerOut:
    svc = MarketDataService(db)
    t = await svc.get_ticker(await svc.get_asset(symbol))
    return TickerOut(**t.to_dict())


@router.get("/assets/{symbol}/candles", response_model=CandlesResponse)
async def candles(
    symbol: str,
    db: DbSession,
    _: CurrentUser,
    timeframe: str = Query("1h"),
    limit: int = Query(300, ge=10, le=2000),
) -> Response:
    svc = MarketDataService(db)
    asset = await svc.get_asset(symbol)
    # Fetch extra history so long indicators (SMA200) are warmed up across the visible range.
    series = await svc.get_candles(asset, timeframe, limit=min(limit + 200, 2000))
    fingerprint = hash(tuple((c.ts, c.open, c.high, c.low, c.close, c.volume) for c in series.candles))
    key = (asset.symbol, timeframe, limit, series.source, series.is_sample, len(series.candles), fingerprint)
    body = _chart_memo.get(key)
    if body is None:
        df = add_standard_indicators(candles_to_frame(series.candles))
        body = to_json(
            {
                "symbol": asset.symbol,
                "timeframe": timeframe,
                "candles": [
                    {"time": int(c.ts.timestamp()), "open": c.open, "high": c.high, "low": c.low, "close": c.close, "volume": c.volume}
                    for c in series.candles[-limit:]
                ],
                "indicators": columns_to_points(df.iloc[-limit:], INDICATOR_COLUMNS),
                "latest": latest_snapshot(df),
            }
        )
        _chart_memo[key] = body
        if len(_chart_memo) > CHART_MEMO_SIZE:
            _chart_memo.popitem(last=False)
    else:
        _chart_memo.move_to_end(key)
    # Provenance of *this* series (an asset may be served by a non-default provider), always current.
    meta = DataMeta(
        source=series.source,
        is_sample=series.is_sample,
        attribution=series.attribution,
        stale=series.stale,
        fetched_at=series.fetched_at,
    )
    return Response(content=body[:-1] + b',"meta":' + meta.model_dump_json().encode() + b"}", media_type="application/json")


@router.get("/assets/{symbol}/history")
async def history_coverage(symbol: str, db: DbSession, _: CurrentUser, timeframe: str = Query("1h")) -> dict:
    """How many closed candles are stored for long backtests (sample data is generated, not stored)."""
    svc = MarketDataService(db)
    if timeframe not in TIMEFRAMES:
        raise ValidationFailedError(f"Unsupported timeframe '{timeframe}'", details={"allowed": list(TIMEFRAMES)})
    return {"symbol": symbol.upper(), "timeframe": timeframe, **await svc.history_coverage(await svc.get_asset(symbol), timeframe)}


@router.get("/assets/{symbol}/seasonality", dependencies=[rate_limit("backtest", "compute_rate_limit_per_minute")])
async def asset_seasonality(symbol: str, db: DbSession, _: CurrentUser) -> dict:
    """Average return by weekday and calendar month (up to 2000 closed daily candles) and by UTC hour (up to 2000
    closed hourly candles), with each bucket's sample size and t-statistic. Past averages, not a forecast."""
    svc = MarketDataService(db)
    asset = await svc.get_asset(symbol)
    daily = await svc.get_candles(asset, "1d", limit=2000)
    hourly = await svc.get_candles(asset, "1h", limit=2000)
    d = seas.closed_closes(daily.candles, timedelta(days=1))
    h = seas.closed_closes(hourly.candles, timedelta(hours=1))
    return {
        "symbol": asset.symbol, "min_returns": seas.MIN_RETURNS, "notable_t": seas.NOTABLE_T, "min_bucket": seas.MIN_BUCKET, "meta": daily.meta(),
        "weekday": seas.by_weekday(d), "month": seas.by_month(d), "hour": seas.by_hour(h),
    }  # fmt: skip


@router.get("/assets/{symbol}/stats")
async def asset_stats(symbol: str, db: DbSession, _: CurrentUser, days: int = Query(365, ge=30, le=1000)) -> dict:
    """Return statistics from the last `days` closed daily candles: volatility, up days, best/worst day, drawdown."""
    svc = MarketDataService(db)
    asset = await svc.get_asset(symbol)
    series = await svc.get_candles(asset, "1d", limit=days + 2)
    closes = rs.closed_daily_closes(series.candles).tail(days + 1)
    base = {"symbol": asset.symbol, "days": days, "min_days": rs.MIN_DAYS, "meta": series.meta()}
    try:
        return base | rs.return_stats(closes, asset.asset_class)
    except ValueError as exc:
        return base | {"days_used": max(len(closes) - 1, 0), "note": str(exc)}


PERFORMANCE_DAYS = 365


@router.get("/performance", dependencies=[rate_limit("backtest", "compute_rate_limit_per_minute")])
async def performance(db: DbSession, _: CurrentUser) -> dict:
    """Every tracked asset's returns over 7, 30, 90 and 365 days, with annualized volatility and distance from its
    high over the last year, from closed daily candles. An asset whose prices can't be had is listed with a note."""
    svc = MarketDataService(db)
    rows: list[dict] = []
    meta = None
    for asset in await svc.list_assets():
        row: dict = {"symbol": asset.symbol, "name": asset.name, "asset_class": asset.asset_class.value}
        try:
            series = await svc.get_candles(asset, "1d", limit=PERFORMANCE_DAYS + 2)
        except AppError as exc:
            rows.append(row | {"note": exc.message})
            continue
        meta = meta or series.meta()
        closes = rs.closed_daily_closes(series.candles).tail(PERFORMANCE_DAYS + 1)
        row |= {"stale": series.stale, "days_used": max(len(closes) - 1, 0)}
        try:
            s = rs.return_stats(closes, asset.asset_class)
        except ValueError as exc:
            rows.append(row | {"note": str(exc)})
            continue
        rows.append(row | {k: s[k] for k in ("last_close", "returns", "volatility_annual_pct", "below_high_pct", "max_drawdown_pct", "end")})
    return {"days": PERFORMANCE_DAYS, "min_days": rs.MIN_DAYS, "assets": rows, "meta": meta or _meta(svc).model_dump(mode="json")}


COMPARE_MAX = 5
COMPARE_STATS = ("window_return_pct", "volatility_annual_pct", "max_drawdown_pct", "up_days_pct", "best_day", "worst_day")


@router.get("/compare")
async def compare_assets(
    db: DbSession,
    _: CurrentUser,
    symbols: str = Query(..., max_length=200, description="2 to 5 comma-separated symbols"),
    days: int = Query(365, ge=30, le=1000),
) -> dict:
    """Assets side by side over the last `days` closed daily candles, on the dates all of them have a close:
    prices rebased to 100 at the start, each one's return statistics, and how their daily returns correlate."""
    wanted = list(dict.fromkeys(s.strip().upper() for s in symbols.split(",") if s.strip()))
    if not 2 <= len(wanted) <= COMPARE_MAX:
        raise ValidationFailedError(f"Pick 2 to {COMPARE_MAX} different assets to compare.")
    svc = MarketDataService(db)
    assets = [await svc.get_asset(s) for s in wanted]
    closes: dict[str, pd.Series] = {}
    meta = None
    for asset in assets:
        series = await svc.get_candles(asset, "1d", limit=days + 2)
        meta = meta or series.meta()
        s = rs.closed_daily_closes(series.candles)
        s.index = pd.DatetimeIndex(s.index).normalize()  # line up by date: providers may stamp daily bars at different hours
        closes[asset.symbol] = s[~s.index.duplicated(keep="last")]
    joined = pd.DataFrame(closes).dropna().sort_index().tail(days + 1)
    base = {"symbols": [a.symbol for a in assets], "days": days, "min_days": rs.MIN_DAYS, "meta": meta,
            "days_used": max(len(joined) - 1, 0)}  # fmt: skip
    if len(joined) - 1 < rs.MIN_DAYS:
        return base | {"note": f"Only {max(len(joined) - 1, 0)} days of closes shared by these assets; at least {rs.MIN_DAYS} are needed."}
    rebased = joined / joined.iloc[0] * 100
    stats = {a.symbol: {k: v for k, v in rs.return_stats(joined[a.symbol], a.asset_class).items() if k in COMPARE_STATS} for a in assets}
    return base | {
        "start": rs.day(joined.index[0]),
        "end": rs.day(joined.index[-1]),
        "dates": [rs.day(t) for t in joined.index],
        "rebased": {sym: [round(float(v), 4) for v in rebased[sym]] for sym in rebased.columns},
        "stats": stats,
        "correlation": corr_mod.correlation(joined.pct_change().dropna()),
    }


@router.get("/sentiment", response_model=SentimentOut)
async def sentiment(db: DbSession, _: CurrentUser) -> SentimentOut:
    svc = MarketDataService(db)
    data = await compute_sentiment(svc)
    return SentimentOut(**data, meta=_meta(svc))
