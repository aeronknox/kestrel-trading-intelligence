"""Every tracked asset's returns over several windows, from closed daily candles."""

from app.core.cache import get_cache
from app.market_data.providers.base import ProviderError

API = "/api/v1/market/performance"


async def test_performance_lists_every_asset(auth_client) -> None:  # type: ignore[no-untyped-def]
    assets = (await auth_client.get("/api/v1/market/assets")).json()
    body = (await auth_client.get(API)).json()
    assert body["days"] == 365 and body["meta"]["is_sample"] is True
    assert [r["symbol"] for r in body["assets"]] == [a["symbol"] for a in assets]
    for row in body["assets"]:
        assert "note" not in row, row
        assert set(row["returns"]) == {"7d", "30d", "90d", "365d"}
        assert row["volatility_annual_pct"] > 0 and row["below_high_pct"] <= 0 and row["max_drawdown_pct"] <= row["below_high_pct"]
        assert 20 <= row["days_used"] <= 365 and row["last_close"] > 0


async def test_one_failing_asset_does_not_break_the_list(auth_client, provider, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    original = provider.get_candles

    async def flaky(symbol: str, timeframe: str, limit: int = 300):  # type: ignore[no-untyped-def]
        if symbol == "ETH-USD":
            raise ProviderError("upstream down")
        return await original(symbol, timeframe, limit=limit)

    monkeypatch.setattr(provider, "get_candles", flaky)
    await get_cache().delete(f"candles:{provider.name}:ETH-USD:1d:367")
    rows = {r["symbol"]: r for r in (await auth_client.get(API)).json()["assets"]}
    assert "unavailable" in rows["ETH-USD"]["note"] and "returns" not in rows["ETH-USD"]  # nothing stored to fall back on
    assert rows["BTC-USD"]["returns"]["30d"] is not None
