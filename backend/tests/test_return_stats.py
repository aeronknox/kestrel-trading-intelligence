"""Return statistics of one asset from its closed daily candles."""

import itertools
import math
from datetime import UTC, datetime, timedelta

import pandas as pd
import pytest

from app.market_data.providers.base import Candle
from app.market_data.return_stats import closed_daily_closes, histogram, return_stats
from app.models.enums import AssetClass

API = "/api/v1/market/assets"


def series(closes: list[float]) -> pd.Series:
    start = datetime(2026, 1, 1, tzinfo=UTC)
    return pd.Series(closes, index=[start + timedelta(days=i) for i in range(len(closes))], dtype=float)


def test_known_series() -> None:
    # 100 → up 10% → down 20% → flat → then +1% a day: the numbers can be checked by hand.
    closes = [100.0, 110.0, 88.0, 88.0] + [88.0 * 1.01 ** (i + 1) for i in range(30)]
    out = return_stats(series(closes), AssetClass.CRYPTO)
    assert out["days_used"] == 33 and out["start"] == "2026-01-01"
    assert out["best_day"] == {"date": "2026-01-02", "pct": pytest.approx(10)}
    assert out["worst_day"] == {"date": "2026-01-03", "pct": pytest.approx(-20)}
    assert out["up_days_pct"] == pytest.approx(31 / 33 * 100)  # the flat day is not up
    assert out["max_drawdown_pct"] == pytest.approx(-20)
    assert out["max_drawdown_peak"] == "2026-01-02" and out["max_drawdown_trough"] == "2026-01-03"
    assert out["returns"]["7d"] == pytest.approx((1.01**7 - 1) * 100)
    assert out["returns"]["90d"] is None  # not enough history: no number
    assert out["window_return_pct"] == pytest.approx((closes[-1] / 100 - 1) * 100)
    assert out["volatility_annual_pct"] == pytest.approx(out["volatility_daily_pct"] * math.sqrt(365))
    assert sum(b["count"] for b in out["histogram"]) == 33
    stock = return_stats(series(closes), AssetClass.STOCK)
    assert stock["volatility_annual_pct"] == pytest.approx(out["volatility_daily_pct"] * math.sqrt(252))


def test_too_few_days() -> None:
    with pytest.raises(ValueError, match="at least 20"):
        return_stats(series([100.0 + i for i in range(15)]), AssetClass.CRYPTO)


def test_histogram_tails_hold_outliers() -> None:
    bins = histogram(pd.Series([0.1, -0.1, 0.6, 50.0, -50.0]), std_pct=1.0)
    assert bins[0]["lo"] is None and bins[-1]["hi"] is None
    assert bins[0]["count"] == 1 and bins[-1]["count"] == 1  # ±50% land in the end bins
    assert sum(b["count"] for b in bins) == 5
    assert all(b["hi"] == pytest.approx(n["lo"]) for b, n in itertools.pairwise(bins))


def test_forming_bar_left_out() -> None:
    now = datetime(2026, 3, 10, 12, tzinfo=UTC)
    day = timedelta(days=1)
    candles = [Candle(ts=datetime(2026, 3, d, tzinfo=UTC), open=1, high=1, low=1, close=float(d), volume=0) for d in (7, 8, 9, 10)]
    closes = closed_daily_closes(candles, now)
    assert list(closes) == [7.0, 8.0, 9.0]  # the 10th has not closed at 12:00
    assert closes.index[-1] + day <= now


async def test_endpoint(auth_client) -> None:  # type: ignore[no-untyped-def]
    body = (await auth_client.get(f"{API}/BTC-USD/stats", params={"days": 90})).json()
    assert body["symbol"] == "BTC-USD" and body["days"] == 90 and body["meta"]["is_sample"] is True
    assert 20 <= body["days_used"] <= 90
    assert 0 <= body["up_days_pct"] <= 100 and body["max_drawdown_pct"] <= 0
    assert body["best_day"]["pct"] >= body["worst_day"]["pct"]
    assert sum(b["count"] for b in body["histogram"]) == body["days_used"]
    assert (await auth_client.get(f"{API}/BTC-USD/stats", params={"days": 5})).status_code == 422
    assert (await auth_client.get(f"{API}/NOPE-XYZ/stats")).status_code == 404
