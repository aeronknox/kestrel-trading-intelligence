"""Seasonality: average return by weekday, month and UTC hour, from closed candles."""

from datetime import UTC, datetime, timedelta

import pandas as pd
import pytest

from app.market_data.providers.base import Candle
from app.market_data.seasonality import by_hour, by_month, by_weekday, closed_closes

API = "/api/v1/market/assets"


def daily(closes: list[float], start: datetime = datetime(2024, 1, 1, tzinfo=UTC)) -> pd.Series:  # a Monday
    return pd.Series(closes, index=pd.DatetimeIndex([start + timedelta(days=i) for i in range(len(closes))]), dtype=float)


def test_weekday_pattern_is_found_and_flagged() -> None:
    # Every Monday rises 2% (with a little noise), every other day falls or rises 0.1% in turn.
    closes, price = [100.0], 100.0
    for i in range(1, 7 * 30):
        day = i % 7  # 0 = Monday
        move = (0.02 + (0.001 if i % 2 else -0.001)) if day == 0 else (0.001 if i % 2 else -0.001)
        price *= 1 + move
        closes.append(price)
    out = by_weekday(daily(closes))
    mon, tue = out["buckets"][0], out["buckets"][1]
    assert out["n"] == 7 * 30 - 1 and sum(b["n"] for b in out["buckets"]) == out["n"]
    assert mon["label"] == "Mon" and mon["mean_pct"] == pytest.approx(2, abs=0.01) and mon["up_pct"] == 100
    assert mon["notable"] is True and mon["t"] > 10
    assert abs(tue["mean_pct"]) < 0.1 and tue["notable"] is False


def test_month_uses_complete_months_only() -> None:
    # Jan 1 → Apr 15: month ends Jan 31, Feb 29, Mar 31 are complete; April is not over.
    s = daily([100.0 + i for i in range(106)])
    out = by_month(s)
    assert out["n"] < 20 and out["buckets"] == [] and "complete months" in out["note"]
    long = daily([100.0 * 1.001**i for i in range(800)])
    m = by_month(long)
    assert m["n"] == 25 and sum(b["n"] for b in m["buckets"]) == 25  # Feb 2024 → Feb 2026, March 2026 still open
    assert all(b["mean_pct"] > 0 for b in m["buckets"] if b["n"])
    # About two returns per month: never flagged, however steady, because two numbers prove nothing.
    assert all(b["few"] and not b["notable"] for b in m["buckets"])


def test_hour_buckets_use_utc_hour() -> None:
    start = datetime(2024, 1, 1, tzinfo=UTC)
    s = pd.Series([100.0 + (1 if (i % 24) == 13 else 0) for i in range(24 * 10)],
                  index=pd.DatetimeIndex([start + timedelta(hours=i) for i in range(24 * 10)]), dtype=float)  # fmt: skip
    out = by_hour(s)
    assert len(out["buckets"]) == 24 and out["buckets"][13]["label"] == "13"
    assert out["buckets"][13]["mean_pct"] == pytest.approx(1)  # 13:00 rises 1%…
    assert out["buckets"][14]["mean_pct"] < 0  # …and 14:00 gives it back


def test_unfinished_bar_left_out() -> None:
    now = datetime(2026, 3, 10, 12, 30, tzinfo=UTC)
    bars = [Candle(ts=datetime(2026, 3, 10, h, tzinfo=UTC), open=1, high=1, low=1, close=float(h + 1), volume=0) for h in (10, 11, 12)]
    assert list(closed_closes(bars, timedelta(hours=1), now)) == [11.0, 12.0]


async def test_endpoint(auth_client) -> None:  # type: ignore[no-untyped-def]
    body = (await auth_client.get(f"{API}/BTC-USD/seasonality")).json()
    assert body["symbol"] == "BTC-USD" and body["meta"]["is_sample"] is True
    assert [b["label"] for b in body["weekday"]["buckets"]] == ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    assert len(body["hour"]["buckets"]) == 24 and body["hour"]["n"] >= 20
    assert sum(b["n"] for b in body["weekday"]["buckets"]) == body["weekday"]["n"]
    assert (await auth_client.get(f"{API}/NOPE-XYZ/seasonality")).status_code == 404
