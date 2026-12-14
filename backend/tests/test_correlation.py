"""Correlation of the assets you hold: daily returns over a recent window."""

import numpy as np
import pandas as pd
import pytest

from app.paper_trading.correlation import correlation

API = "/api/v1/paper"


def test_correlation_of_known_series() -> None:
    rng = np.random.default_rng(1)
    a = rng.normal(0, 0.02, 60)
    returns = pd.DataFrame({"A": a, "B": a * 2, "C": -a, "D": rng.normal(0, 0.02, 60)})
    out = correlation(returns)
    m = dict(zip(out["symbols"], out["matrix"], strict=True))
    assert m["A"][0] == pytest.approx(1) and m["A"][1] == pytest.approx(1)  # B moves exactly with A
    assert m["A"][2] == pytest.approx(-1)  # C exactly against it
    assert abs(m["A"][3]) < 0.4  # D unrelated
    assert out["most_correlated"][0]["correlation"] == pytest.approx(1)
    assert {out["most_correlated"][0]["a"], out["most_correlated"][0]["b"]} == {"A", "B"}
    assert out["high_pairs"] == 1  # only A–B is at or above 0.8


async def buy(client, symbol: str, qty: float) -> None:  # type: ignore[no-untyped-def]
    resp = await client.post(f"{API}/orders", json={"symbol": symbol, "side": "buy", "order_type": "market", "quantity": qty})
    assert resp.json()["status"] == "filled", resp.text


async def test_needs_two_holdings(auth_client, provider) -> None:  # type: ignore[no-untyped-def]
    assert "at least two assets" in (await auth_client.get(f"{API}/correlation")).json()["note"]
    await provider.set_price("BTC-USD", 50_000.0)
    await buy(auth_client, "BTC-USD", 0.1)
    body = (await auth_client.get(f"{API}/correlation")).json()
    assert body["symbols"] == ["BTC-USD"] and "at least two assets" in body["note"]


async def test_matrix_for_holdings(auth_client, provider) -> None:  # type: ignore[no-untyped-def]
    for sym, price, qty in (("BTC-USD", 50_000.0, 0.1), ("ETH-USD", 3_000.0, 1.0), ("SOL-USD", 100.0, 10.0)):
        await provider.set_price(sym, price)
        await buy(auth_client, sym, qty)
    body = (await auth_client.get(f"{API}/correlation", params={"days": 60})).json()
    assert body["symbols"] == ["BTC-USD", "ETH-USD", "SOL-USD"] and body["days"] == 60
    assert body["days_used"] >= 20 and body["meta"]["is_sample"] is True
    m = body["matrix"]
    assert all(m[i][i] == pytest.approx(1) for i in range(3))
    assert all(m[i][j] == pytest.approx(m[j][i]) for i in range(3) for j in range(3))  # symmetric
    assert -1 <= body["average"] <= 1 and len(body["most_correlated"]) == 3
    assert (await auth_client.get(f"{API}/correlation", params={"days": 10})).status_code == 422
