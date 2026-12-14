"""Seasonality of one asset: its average return by weekday, by calendar month and by hour of day (UTC).

Built only from closed candles of the market data provider: daily closes for weekdays, complete calendar months
from those daily closes, and hourly closes for hours. Each bucket reports how many returns it holds and a t-statistic
(mean ÷ standard error), so a pattern resting on a few samples is visible as such: |t| below 2 is well within what
chance produces, and a bucket with fewer than MIN_BUCKET returns is never flagged. Past averages are not a forecast, and with many buckets some will look notable by luck alone.
"""

import math
from datetime import UTC, datetime, timedelta

import pandas as pd

from app.market_data.providers.base import Candle

WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
MIN_RETURNS = 20  # below this many returns in a view there is no answer for it
NOTABLE_T = 2.0
MIN_BUCKET = 8  # a bucket with fewer returns is never flagged: a t-statistic on a handful of numbers says little


def closed_closes(candles: list[Candle], bar: timedelta, now: datetime | None = None) -> pd.Series:
    """Closes of the bars that have finished, indexed by bar open time (UTC)."""
    now = now or datetime.now(UTC)
    rows = [(c.ts, c.close) for c in candles if c.ts + bar <= now and c.close > 0]
    s = pd.Series([r[1] for r in rows], index=pd.DatetimeIndex([r[0] for r in rows]), dtype=float)
    return s[~s.index.duplicated(keep="last")].sort_index()


def bucket_stats(returns_pct: pd.Series, keys: pd.Index | pd.Series, labels: tuple[str, ...]) -> list[dict]:
    """Per bucket: count, mean, median, share of rises and t-statistic. Buckets with no returns have n = 0."""
    frame = pd.DataFrame({"r": returns_pct.to_numpy(), "k": list(keys)})
    out = []
    for i, label in enumerate(labels):
        r = frame.loc[frame["k"] == i, "r"]
        n = len(r)
        mean = float(r.mean()) if n else None
        sd = float(r.std(ddof=1)) if n > 1 else None
        t = mean / (sd / math.sqrt(n)) if mean is not None and sd and sd > 0 else None
        out.append({
            "label": label, "n": n, "mean_pct": mean, "median_pct": float(r.median()) if n else None,
            "up_pct": float((r > 0).mean() * 100) if n else None, "t": t,
            "notable": t is not None and abs(t) >= NOTABLE_T and n >= MIN_BUCKET, "few": n < MIN_BUCKET,
        })  # fmt: skip
    return out


def _view(returns_pct: pd.Series, keys: pd.Index | pd.Series, labels: tuple[str, ...], what: str) -> dict:
    if len(returns_pct) < MIN_RETURNS:
        return {"n": len(returns_pct), "buckets": [], "note": f"Only {len(returns_pct)} {what}; at least {MIN_RETURNS} are needed."}
    return {
        "n": len(returns_pct),
        "start": returns_pct.index[0].date().isoformat(),
        "end": returns_pct.index[-1].date().isoformat(),
        "buckets": bucket_stats(returns_pct, keys, labels),
    }


def by_weekday(daily: pd.Series) -> dict:
    """Each day's return (close over the previous close) grouped by the weekday of that day's bar."""
    r = (daily.pct_change() * 100).dropna()
    return _view(r, r.index.dayofweek, WEEKDAYS, "daily returns")


def by_month(daily: pd.Series) -> dict:
    """Each complete calendar month's return (last close over the previous month's last close)."""
    if daily.empty:
        return _view(pd.Series(dtype=float), pd.Index([]), MONTHS, "complete months")
    utc = daily.index.tz_convert(None) if daily.index.tz is not None else daily.index  # months in UTC
    month_end = daily.groupby(utc.to_period("M")).last()
    month_end = month_end.iloc[:-1]  # the current month is not over yet
    r = (month_end.pct_change() * 100).dropna()
    r.index = r.index.to_timestamp()
    return _view(r, r.index.month - 1, MONTHS, "complete months")


def by_hour(hourly: pd.Series) -> dict:
    """Each hour's return grouped by the UTC hour its bar opened."""
    r = (hourly.pct_change() * 100).dropna()
    return _view(r, r.index.hour, tuple(f"{h:02d}" for h in range(24)), "hourly returns")
