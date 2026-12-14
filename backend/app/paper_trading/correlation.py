"""How the assets you hold moved together: correlation of their daily returns over a recent window.

Prices are daily closes from the market data provider, aligned on the days every asset has a close.
Nothing is estimated or filled in: with fewer than MIN_DAYS shared days there is no answer. Correlation
says nothing about direction or the future; it shows how much holdings that look different are really
one bet.
"""

import itertools
import math

import pandas as pd

from app.indicators.technical import candles_to_frame
from app.market_data.service import MarketDataService
from app.models.market import Asset

MIN_DAYS = 20
HIGH = 0.8  # pairs at or above this move largely as one


async def daily_returns(market: MarketDataService, assets: list[Asset], days: int) -> tuple[pd.DataFrame, dict | None]:
    """Daily returns of each asset on the days all of them have a close, and where the prices came from."""
    closes: dict[str, pd.Series] = {}
    meta: dict | None = None
    for asset in assets:
        series = await market.get_candles(asset, "1d", limit=days + 1)
        frame = candles_to_frame(series.candles)
        if frame.empty:
            continue
        closes[asset.symbol] = frame.set_index("ts")["close"]
        meta = meta or series.meta()
    joined = pd.DataFrame(closes).dropna().sort_index().tail(days + 1)
    return joined.pct_change().dropna(), meta


def correlation(returns: pd.DataFrame) -> dict:
    symbols = list(returns.columns)
    corr = returns.corr()

    def val(a: str, b: str) -> float | None:
        v = float(corr.loc[a, b])
        return v if math.isfinite(v) else None

    pairs = [(a, b, val(a, b)) for a, b in itertools.combinations(symbols, 2)]
    known = [(a, b, v) for a, b, v in pairs if v is not None]
    known.sort(key=lambda p: -p[2])
    return {
        "symbols": symbols,
        "matrix": [[val(a, b) for b in symbols] for a in symbols],
        "average": sum(v for _, _, v in known) / len(known) if known else None,
        "most_correlated": [{"a": a, "b": b, "correlation": v} for a, b, v in known[:3]],
        "high_pairs": sum(1 for *_, v in known if v >= HIGH),
    }
