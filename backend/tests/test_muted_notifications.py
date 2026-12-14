"""Turning notification kinds off: muted kinds aren't recorded (nor sent to the webhook); margin calls can't be muted."""

from app.services.price_alerts import check_price_alerts
from tests.test_stop_orders import API, order

SETTINGS = "/api/v1/users/me/settings"


async def kinds(client) -> list[str]:  # type: ignore[no-untyped-def]
    await client.get(f"{API}/portfolio")  # runs order matching
    return [n["kind"] for n in (await client.get("/api/v1/notifications")).json()["notifications"]]


async def test_muted_kinds_are_not_recorded(auth_client, provider) -> None:  # type: ignore[no-untyped-def]
    resp = await auth_client.patch(SETTINGS, json={"muted_notifications": ["order_filled", "price_alert", "order_filled"]})
    assert resp.status_code == 200 and resp.json()["muted_notifications"] == ["order_filled", "price_alert"]

    await provider.set_price("SOL-USD", 100.0)
    lim = await order(auth_client, order_type="limit", limit_price=90, quantity=1)
    await auth_client.post("/api/v1/price-alerts", json={"symbol": "SOL-USD", "target": 95})
    await provider.set_price("SOL-USD", 89.0)  # the limit fills and the alert fires, both silently
    assert await check_price_alerts() == 1
    assert await kinds(auth_client) == []
    assert (await auth_client.get(f"{API}/orders")).json()[0]["id"] == lim["id"]
    assert (await auth_client.get("/api/v1/price-alerts")).json()[0]["triggered_at"] is not None  # still marked fired

    # Turning them back on: the next fill is notified.
    await auth_client.patch(SETTINGS, json={"muted_notifications": []})
    await order(auth_client, order_type="limit", limit_price=80, quantity=1)
    await provider.set_price("SOL-USD", 79.0)
    assert await kinds(auth_client) == ["order_filled"]


async def test_margin_calls_cannot_be_muted(auth_client) -> None:  # type: ignore[no-untyped-def]
    resp = await auth_client.patch(SETTINGS, json={"muted_notifications": ["margin_call"]})
    assert resp.status_code == 422
    assert (await auth_client.patch(SETTINGS, json={"muted_notifications": ["nonsense"]})).status_code == 422
