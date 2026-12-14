"""Assets side by side: rebased prices, return statistics and correlation from closed daily candles."""

import pytest

API = "/api/v1/market/compare"


async def test_compare_two_assets(auth_client) -> None:  # type: ignore[no-untyped-def]
    body = (await auth_client.get(API, params={"symbols": "btc-usd, ETH-USD,BTC-USD", "days": 90})).json()
    assert body["symbols"] == ["BTC-USD", "ETH-USD"]  # upper-cased, duplicates dropped, order kept
    assert body["meta"]["is_sample"] is True and 20 <= body["days_used"] <= 90
    assert len(body["dates"]) == body["days_used"] + 1 == len(body["rebased"]["BTC-USD"])
    assert body["dates"] == sorted(body["dates"]) and body["start"] == body["dates"][0]
    for sym in body["symbols"]:
        series = body["rebased"][sym]
        assert series[0] == pytest.approx(100)  # every line starts at 100
        stats = body["stats"][sym]
        assert stats["window_return_pct"] == pytest.approx(series[-1] - 100, abs=1e-3)
        assert stats["max_drawdown_pct"] <= 0 and stats["volatility_annual_pct"] > 0
        assert stats["best_day"]["pct"] >= stats["worst_day"]["pct"]
    corr = body["correlation"]
    assert corr["symbols"] == ["BTC-USD", "ETH-USD"]
    assert corr["matrix"][0][0] == pytest.approx(1) and corr["matrix"][0][1] == pytest.approx(corr["matrix"][1][0])


async def test_compare_rejects_bad_input(auth_client) -> None:  # type: ignore[no-untyped-def]
    one = await auth_client.get(API, params={"symbols": "BTC-USD,btc-usd"})
    assert one.status_code == 422 and "2 to 5" in one.text
    six = ",".join(["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "ADA-USD", "DOGE-USD"])
    assert (await auth_client.get(API, params={"symbols": six})).status_code == 422
    assert (await auth_client.get(API, params={"symbols": "BTC-USD,NOPE-XYZ"})).status_code == 404
    assert (await auth_client.get(API, params={"symbols": "BTC-USD,ETH-USD", "days": 10})).status_code == 422
