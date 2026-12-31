"""Seções da página pública, textos de busca e pagamentos."""

from typing import Any
from uuid import uuid7

import pytest

from .world import Panel, World


def section(panel: Panel, kind: str) -> Any:
    return next(s for s in panel.get("/landing/sections")["items"] if s["type"] == kind)


def save(panel: Panel, kind: str, content: dict[str, Any]) -> Any:
    row = section(panel, kind)
    url = f"/landing/sections/{row['id']}"
    return panel.ok("PATCH", url, {"version": row["version"], "content": content})


def test_section_content_follows_its_type(world: World) -> None:
    panel = world.panel()
    row = section(panel, "faq")
    url = f"/landing/sections/{row['id']}"
    items = [{"question": "Tem vestiário?", "answer": "Sim, com [mapa](https://site.com)."}]
    saved = panel.ok("PATCH", url, {"version": 1, "content": {"items": items}})
    assert (saved["content"], saved["version"]) == ({"items": items}, 2)
    wrong = {"version": 2, "content": {"items": [{"question": "Oi", "answer": "x"}]}}
    assert list(panel.error("PATCH", url, wrong)[2]) == ["content.items.0.question"]
    # Um campo de outro tipo de seção não é aceito.
    other = {"version": 2, "content": {"image_id": str(uuid7())}}
    assert list(panel.error("PATCH", url, other)[2]) == ["content.image_id"]
    assert list(panel.error("PATCH", url, {"version": 2, "variant": "neon"})[2]) == ["variant"]
    assert panel.ok("PATCH", url, {"version": 2, "enabled": False})["enabled"] is False


def test_image_in_a_section_cannot_be_deleted(world: World) -> None:
    panel = world.panel()
    first, second = (world.media(panel.arena) for _ in range(2))
    save(panel, "gallery", {"image_ids": [first, second]})
    button = {"action": "section", "label": "Ver quadras", "section": "courts"}
    save(panel, "hero", {"image_id": first, "primary_button": button})
    save(panel, "gallery", {"image_ids": [second]})
    assert panel.error("DELETE", f"/media/{first}")[1] == "media_in_use"
    save(panel, "hero", {"title": "Jogue hoje"})
    panel.ok("DELETE", f"/media/{first}")
    assert panel.error("DELETE", f"/media/{second}")[1] == "media_in_use"


@pytest.mark.parametrize(
    "button",
    [
        {"action": "link", "label": "Ir", "url": "javascript:alert(1)"},
        {"action": "link", "label": "Ir"},
        {"action": "apagar", "label": "Ir"},
        {"action": "book"},
    ],
)
def test_buttons_only_do_what_is_listed(world: World, button: Any) -> None:
    panel = world.panel(world.alpha)
    row = section(panel, "hero")
    body = {"version": row["version"], "content": {"primary_button": button}}
    status, _, fields = panel.error("PATCH", f"/landing/sections/{row['id']}", body)
    assert status == 422
    assert all(name.startswith("content.primary_button") for name in fields)


def test_sections_order(world: World) -> None:
    panel = world.panel()
    ids = [s["id"] for s in panel.get("/landing/sections")["items"]]
    found = panel.ok("PUT", "/landing/sections/order", {"ids": ids[::-1]})
    assert [s["id"] for s in found] == ids[::-1]
    entry = panel.get("/audit-logs?limit=1")["items"][0]
    assert entry["changes"]["order"][1][0] == "contact"


def test_seo_shares_the_version_with_the_settings(world: World) -> None:
    panel = world.panel()
    seo = {"version": 1, "seo_title": "Arena no Recife", "seo_image_id": world.media(panel.arena)}
    assert panel.ok("PUT", "/landing/seo", seo)["version"] == 2
    assert panel.get("/settings")["version"] == 2
    long = {"version": 2, "seo_title": "x" * 71}
    assert list(panel.error("PUT", "/landing/seo", long)[2]) == ["seo_title"]


# Pagamentos -------------------------------------------------------------------------------

PIX = {"pix_key": "529.982.247-25", "pix_key_type": "cpf", "pix_holder_name": "Marina Duarte"}
DEPOSIT = {"policy": "deposit", "deposit_type": "percent", "deposit_value": 30}


def test_deposit_needs_a_way_to_be_paid(world: World) -> None:
    panel = world.panel()
    url = "/payment-settings"
    assert list(panel.error("PUT", url, {"version": 1} | DEPOSIT)[2]) == ["pix_key"]
    saved = panel.ok("PUT", url, {"version": 1, "require_payment_to_confirm": True} | DEPOSIT | PIX)
    assert (saved["pix_key"], saved["version"]) == ("52998224725", 2)

    current = panel.get("/payment-methods")
    methods = [{k: m[k] for k in ("method", "is_active", "instructions")}
               for m in current["methods"]]  # fmt: skip
    without = [m | {"is_active": m["method"] != "pix"} for m in methods]
    assert list(panel.error("PUT", "/payment-methods", {"version": 2, "methods": without})[2]) == [
        "methods"
    ]

    # Voltar ao pagamento no local apaga o sinal e libera o PIX.
    back = panel.ok("PUT", url, {"version": 2, "policy": "on_site", "deposit_value": 30})
    assert (back["deposit_type"], back["deposit_value"], back["pix_key"]) == (None, None, None)
    saved = panel.ok("PUT", "/payment-methods", {"version": 3, "methods": without[::-1]})
    assert [m["method"] for m in saved["methods"]] == ["debit_card", "credit_card", "cash", "pix"]
    assert saved["version"] == 4 and not saved["methods"][3]["is_active"]
    assert panel.error("PUT", url, {"version": 3, "policy": "on_site"})[1] == "version_conflict"


@pytest.mark.parametrize(
    ("change", "field"),
    [
        (DEPOSIT | {"deposit_value": 100}, "deposit_value"),
        ({"policy": "deposit"}, "deposit_value"),
        ({"policy": "on_site", "require_payment_to_confirm": True}, "require_payment_to_confirm"),
        ({"pix_holder_name": None}, "pix_holder_name"),
        ({"pix_key_type": "cnpj"}, "pix_key"),
        ({"payment_timeout_minutes": 1}, "payment_timeout_minutes"),
    ],
)
def test_wrong_payment_settings(world: World, change: Any, field: str) -> None:
    body = {"version": 1, "policy": "full"} | PIX | change
    status, _, fields = world.panel(world.alpha).error("PUT", "/payment-settings", body)
    assert (status, list(fields)) == (422, [field])


def test_each_payment_method_appears_once(world: World) -> None:
    pix = {"method": "pix", "is_active": True}
    panel = world.panel(world.alpha)
    assert panel.error("PUT", "/payment-methods", {"version": 1, "methods": [pix] * 4})[0] == 422
