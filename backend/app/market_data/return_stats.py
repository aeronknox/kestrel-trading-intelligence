"""Return statistics of one asset from its daily closes: how much it moved, how often it rose, its best and
worst days, and its worst fall from a high.

Everything comes from closed daily candles of the market data provider; the bar still forming today is left
out, and nothing is estimated or filled in. With fewer than MIN_DAYS daily returns there is no answer.
These describe the past window only: they are not a forecast.
"""

import math
from datetime import UTC, datetime, timedelta

import pandas as pd

from app.market_data.providers.base import Candle
from app.models.enums import AssetClass

MIN_DAYS = 20
PERIODS = (7, 30, 90, 365)
# Trading days in a year, to annualize daily volatility: crypto trades every day.
DAYS_PER_YEAR = {AssetClass.CRYPTO: 365, AssetClass.STOCK: 252, AssetClass.FOREX: 260}
NICE_WIDTHS = (0.1, 0.25, 0.5, 1.0, 2.0, 5.0, 10.0)  # histogram bin widths, in %
MAX_BINS_PER_SIDE = 10


def closed_daily_closes(candles: list[Candle], now: datetime | None = None) -> pd.Series:
    """Closes of the daily bars that have finished, indexed by bar date."""
    now = now or datetime.now(UTC)
    rows = [(c.ts, c.close) for c in candles if c.ts + timedelta(days=1) <= now and c.close > 0]
    if not rows:
        return pd.Series(dtype=float)
    s = pd.Series([r[1] for r in rows], index=[r[0] for r in rows], dtype=float)
    return s[~s.index.duplicated(keep="last")].sort_index()


def _bin_width(std_pct: float) -> float:
    target = std_pct / 2
    return next((w for w in NICE_WIDTHS if w >= target), NICE_WIDTHS[-1])


def histogram(returns_pct: pd.Series, std_pct: float) -> list[dict]:
    """Daily returns counted in equal bins around 0; the two end bins also hold everything beyond them."""
    w = _bin_width(std_pct)
    side = max(1, min(MAX_BINS_PER_SIDE, math.ceil(3 * std_pct / w)))
    edges = [w * i for i in range(-side, side + 1)]
    counts = [0] * (len(edges) - 1)
    for r in returns_pct:
        i = min(max(math.floor(r / w) + side, 0), len(counts) - 1)
        counts[i] += 1
    return [
        {"lo": None if i == 0 else edges[i], "hi": None if i == len(counts) - 1 else edges[i + 1], "count": n}
        for i, n in enumerate(counts)
    ]


def _day(ts: object) -> str:
    return ts.date().isoformat() if isinstance(ts, datetime | pd.Timestamp) else str(ts)


def return_stats(closes: pd.Series, asset_class: AssetClass) -> dict:
    """Statistics of the daily returns in `closes` (closed bars only). Raises ValueError below MIN_DAYS."""
    rets = closes.pct_change().dropna() * 100
    if len(rets) < MIN_DAYS:
        raise ValueError(f"Only {len(rets)} daily returns; at least {MIN_DAYS} are needed.")
    std = float(rets.std(ddof=1))
    per_year = DAYS_PER_YEAR.get(asset_class, 365)
    peak = closes.cummax()
    dd = (closes / peak - 1) * 100
    trough = dd.idxmin()
    last = float(closes.iloc[-1])
    best, worst = rets.idxmax(), rets.idxmin()
    return {
        "days_used": len(rets),
        "start": _day(closes.index[0]),
        "end": _day(closes.index[-1]),
        "last_close": last,
        "returns": {
            f"{n}d": (last / float(closes.iloc[-1 - n]) - 1) * 100 if len(closes) > n else None for n in PERIODS
        },
        "window_return_pct": (last / float(closes.iloc[0]) - 1) * 100,
        "mean_daily_pct": float(rets.mean()),
        "median_daily_pct": float(rets.median()),
        "volatility_daily_pct": std,
        "volatility_annual_pct": std * math.sqrt(per_year),
        "days_per_year": per_year,
        "up_days_pct": float((rets > 0).mean() * 100),
        "best_day": {"date": _day(best), "pct": float(rets[best])},
        "worst_day": {"date": _day(worst), "pct": float(rets[worst])},
        "max_drawdown_pct": float(dd.min()),
        "max_drawdown_peak": _day(closes.loc[:trough].idxmax()),
        "max_drawdown_trough": _day(trough),
        "below_high_pct": float(dd.iloc[-1]),
        "moves_over_2std": int((rets.abs() > 2 * std).sum()),
        "histogram": histogram(rets, std),
    }
