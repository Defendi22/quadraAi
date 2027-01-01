"""Configuração inicial, dados da arena, módulos, limites, auditoria e versões."""

from concurrent.futures import ThreadPoolExecutor
from importlib import util
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text

from .test_isolation import snapshot
from .world import Arena, Panel, World

SETTINGS = {"name": "Arena Nova", "timezone": "America/Recife"}
CONFIGURATION = (
    "tenant_settings", "tenant_branding", "tenant_landing_sections", "operating_schedules",
    "operating_hours", "booking_rules", "tenant_payment_methods", "tenant_payment_settings",
)  # fmt: skip


def features(world: World, arena: Arena, **body: Any) -> str:
    """Exceção dada pelo Super Admin."""
    response = world.client.post(
        f"/api/platform/tenants/{arena.id}/features",
        headers=world.admin_headers,
        json={"reason": "Negociado por telefone"} | body,
    )
    assert response.is_success, response.text
    return str(response.json()["id"])


def change_plan(world: World, arena: Arena, plan: str) -> None:
    url = f"/api/platform/tenants/{arena.id}"
    now = world.client.get(url, headers=world.admin_headers).json()["subscription"]
    body = {key: value for key, value in now.items() if key != "situation"}
    response = world.client.put(
        f"{url}/subscription",
        headers=world.admin_headers,
        json=body | {"plan_id": world.plan_id(plan)},
    )
    assert response.is_success, response.text


def module(panel: Panel, key: str) -> Any:
    return next(item for item in panel.get("/modules") if item["key"] == key)


# Configuração inicial ---------------------------------------------------------------------


def test_new_arena_is_ready_to_configure(world: World) -> None:
    panel = world.panel()
    settings = panel.get("/settings")
    assert (settings["name"], settings["version"]) == ("Arena Teste", 1)
    assert panel.get("/branding")["warnings"] == []
    sections = panel.get("/landing/sections")["items"]
    assert [s["position"] for s in sections] == list(range(12))
    assert sections[0]["type"] == "hero" and all(s["enabled"] for s in sections)
    hours = panel.get("/operating-hours")
    assert len(hours["arena"]["ranges"]) == 7 and hours["courts"] == []
    assert panel.get("/booking-rules")["courts"] == []
    assert all(m["is_active"] for m in panel.get("/payment-methods")["methods"])
    assert panel.get("/payment-settings")["policy"] == "on_site"

    # O que a tela recebe pode ser salvo de volta sem mudar nada, então é tudo válido.
    before = world.config_version(panel.arena)
    rules = panel.get("/booking-rules")
    panel.ok("PUT", "/settings", settings)
    panel.ok("PUT", "/booking-rules", rules["default"] | {"version": rules["version"]})
    panel.ok("PUT", "/operating-hours", hours["arena"])
    panel.ok("PUT", "/payment-settings", panel.get("/payment-settings"))
    for section in sections:
        body = {"version": 1, "variant": section["variant"], "content": section["content"]}
        panel.ok("PATCH", f"/landing/sections/{section['id']}", body)
    assert world.config_version(panel.arena) == before


def test_setup_follows_what_the_arena_has_configured(world: World) -> None:
    panel = world.panel()

    def missing() -> list[str]:
        return [step["key"] for step in panel.get("/setup") if not step["done"]]

    # O horário já vem preenchido.
    assert missing() == ["contact", "modality", "court", "price", "branding", "publish"]
    settings = SETTINGS | {"whatsapp": "11987654321", "city": "Recife", "state": "PE"}
    panel.ok("PUT", "/settings", settings | {"version": 1})
    modality = panel.ok("POST", "/modalities", {"name": "Tamboréu"})
    assert missing() == ["court", "price", "branding", "publish"]
    court = {"name": "Quadra 1", "modality_ids": [modality["id"]]}
    created = panel.ok("POST", "/courts", court)
    assert missing() == ["price", "branding", "publish"]
    panel.ok("PATCH", f"/courts/{created['id']}", {"version": 1, "base_price_cents": 9000})
    look = panel.get("/branding")
    changed = {key: look[key] for key in ("secondary_color", "font_key", "template_key")}
    panel.ok("PUT", "/branding", changed | {"primary_color": "#7a1f3d", "version": 1})
    assert missing() == ["publish"]
    # Quadra desativada não conta: o cliente não a vê.
    panel.ok("PATCH", f"/courts/{created['id']}", {"version": 2, "status": "inactive"})
    assert missing() == ["court", "price", "publish"]


def test_migration_and_code_create_the_same_configuration(world: World) -> None:
    """Quem já existia recebeu os valores da migration. Quem é novo recebe os do código."""
    path = Path(__file__).parents[1] / "migrations/versions/0004_tenant_configuration.py"
    spec = util.spec_from_file_location("migration_0004", path)
    assert spec and spec.loader
    migration = util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    def rows(db: Any, tenant_id: Any) -> dict[str, list[Any]]:
        ignored = "'id', 'tenant_id', 'schedule_id', 'created_at', 'updated_at'"
        return {
            table: list(
                db.scalars(
                    text(
                        f"SELECT (to_jsonb(x) - ARRAY[{ignored}])::text FROM {table} x"
                        " WHERE tenant_id = :t ORDER BY 1"
                    ),
                    {"t": tenant_id},
                )
            )
            for table in CONFIGURATION
        }

    arena = world.create_arena("Arena Migrada")
    with world.engine.connect() as db:
        created_by_code = rows(db, arena.id)
        for table in reversed(CONFIGURATION):
            db.execute(text(f"DELETE FROM {table}"))
        for statement in migration.BACKFILL:
            db.execute(text(statement))
        assert rows(db, arena.id) == created_by_code
        db.rollback()
    assert all(created_by_code.values())


# Dados da arena ---------------------------------------------------------------------------


def test_settings_are_normalized_and_audited(world: World) -> None:
    panel = world.panel()
    before = world.config_version(panel.arena)
    saved = panel.ok(
        "PUT", "/settings",
        SETTINGS | {
            "version": 1, "document": "11.222.333/0001-81", "whatsapp": "(81) 98765-4321",
            "postal_code": "50000-000", "state": "PE", "latitude": -8.05, "longitude": -34.9,
            "social_links": {"instagram": "https://www.instagram.com/arena"},
        },
    )  # fmt: skip
    assert saved["document"] == "11222333000181"
    assert saved["whatsapp"] == "+5581987654321"
    assert (saved["postal_code"], saved["version"]) == ("50000000", 2)
    assert world.config_version(panel.arena) == before + 1
    entry = panel.get("/audit-logs?limit=1")["items"][0]
    assert entry["action"] == "settings.updated"
    assert entry["changes"]["name"] == ["Arena Teste", "Arena Nova"]
    assert "description" not in entry["changes"]


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"name": "A"}, "name"),
        ({"timezone": "Marte/Base"}, "timezone"),
        ({"document": "123"}, "document"),
        ({"state": "Pernambuco"}, "state"),
        ({"latitude": 10}, "body"),
        ({"social_links": {"instagram": "https://site.com"}}, "social_links.instagram"),
        ({"description": "a\x00b"}, "description"),
        ({"tenant_id": "x"}, "tenant_id"),
    ],
)
def test_wrong_settings_point_to_the_field(world: World, change: Any, field: str) -> None:
    panel = world.panel(world.alpha)
    status, _, fields = panel.error("PUT", "/settings", SETTINGS | {"version": 1} | change)
    assert (status, list(fields)) == (422, [field])


def test_two_people_editing_do_not_overwrite_each_other(world: World) -> None:
    panel = world.panel()

    def save(name: str) -> int:
        body = SETTINGS | {"version": 1, "name": name}
        status: int = panel.call("PUT", "/settings", body).status_code
        return status

    world.headers(panel.email)
    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(save, ["Primeira", "Segunda"])) == [200, 409]
    assert panel.get("/settings")["version"] == 2
    assert panel.error("PUT", "/settings", SETTINGS | {"version": 1})[1] == "version_conflict"


def test_branding(world: World) -> None:
    panel = world.panel()
    logo, photo = world.media(panel.arena, "logo"), world.media(panel.arena)
    look = {"primary_color": "#FFFF00", "secondary_color": "#111111", "font_key": "archivo"}
    saved = panel.ok("PUT", "/branding", look | {"version": 1, "logo_media_id": logo})
    assert saved["primary_color"] == "#ffff00"
    assert (saved["primary_text_color"], saved["secondary_text_color"]) == ("#000000", "#ffffff")
    assert len(saved["warnings"]) == 1
    # Uma foto não serve como logotipo, e uma imagem ainda não processada também não.
    waiting = world.media(panel.arena, "logo", "processing")
    for media in (photo, waiting):
        body = look | {"version": 2, "logo_media_id": media}
        assert list(panel.error("PUT", "/branding", body)[2]) == ["logo_media_id"]
    assert panel.error("PUT", "/branding", look | {"version": 2, "font_key": "comic"})[0] == 422


# Módulos ----------------------------------------------------------------------------------


def test_module_outside_the_plan(world: World) -> None:
    panel = world.panel(plan="inicial")
    enable = ("PUT", "/modules/staff", {"enabled": True})
    assert panel.error(*enable)[:2] == (403, "module_not_in_plan")
    assert not module(panel, "staff")["available"]

    exception = features(world, panel.arena, module_key="staff", effect="grant")
    # Conceder não ativa: a escolha é da arena.
    assert module(panel, "staff")["available"] and not module(panel, "staff")["enabled"]
    assert panel.ok(*enable)["operational"]
    assert "staff" in panel.get("/context")["modules"]

    url = f"/api/platform/tenants/{panel.arena.id}/features/{exception}"
    assert world.client.delete(url, headers=world.admin_headers).status_code == 204
    state = module(panel, "staff")
    assert (state["available"], state["enabled"], state["effective"]) == (False, True, False)
    assert "staff" not in panel.get("/context")["modules"]


def test_expired_and_blocking_exceptions(world: World) -> None:
    panel = world.panel(plan="inicial")
    soon = "2099-01-01T00:00:00Z"
    features(world, panel.arena, module_key="staff", effect="grant", expires_at=soon)
    assert module(panel, "staff")["available"]
    world.execute(
        "UPDATE tenant_features SET expires_at = now() - interval '1 second' WHERE tenant_id = :t",
        t=panel.arena.id,
    )
    assert not module(panel, "staff")["available"]
    features(world, panel.arena, module_key="finance", effect="deny")
    assert not module(panel, "finance")["available"]


def test_module_route_needs_the_module_in_use(world: World) -> None:
    panel = world.panel()
    role = {"name": "Portaria", "permissions": ["schedule.read"]}
    assert panel.error("POST", "/roles", role)[:2] == (403, "module_disabled")
    panel.ok("PUT", "/modules/staff", {"enabled": True})
    panel.ok("POST", "/roles", role)
    change_plan(world, panel.arena, "inicial")
    second = role | {"name": "Bar"}
    assert panel.error("POST", "/roles", second)[:2] == (403, "module_not_in_plan")
    # Nada foi apagado: a função criada antes continua valendo.
    assert "Portaria" in {item["name"] for item in panel.get("/roles")}


def test_module_dependency(world: World) -> None:
    panel = world.panel()
    online = ("PUT", "/modules/online_payments", {"enabled": True})
    assert panel.error(*online)[:2] == (422, "module_not_ready")
    panel.ok("PUT", "/modules/finance", {"enabled": True})
    state = panel.ok(*online)
    # Está no plano e foi ativado, mas ainda não foi lançado.
    assert state["effective"] and not state["operational"]
    assert [p["code"] for p in state["pending"]] == ["coming_soon"]
    finance = panel.ok("PUT", "/modules/finance", {"enabled": False})
    assert finance["required_by"] == ["online_payments"]
    assert not module(panel, "online_payments")["effective"]


def test_online_booking_needs_one_complete_court(world: World) -> None:
    panel = world.panel()

    def missing() -> list[str]:
        return [item["code"] for item in module(panel, "online_booking")["pending"]]

    assert len(missing()) == 3
    modality = panel.ok("POST", "/modalities", {"name": "Padel"})
    panel.ok("POST", "/courts", {"name": "Com preço", "base_price_cents": 9000})
    second = {"name": "Com modalidade", "modality_ids": [modality["id"]]}
    court = panel.ok("POST", "/courts", second)
    # Cada quadra tem uma parte. Nenhuma das duas pode ser reservada.
    assert len(missing()) == 1
    panel.ok("PATCH", f"/courts/{court['id']}", {"version": 1, "base_price_cents": 9000})
    assert module(panel, "online_booking")["operational"]

    panel.ok("PUT", f"/operating-hours/courts/{court['id']}", {"version": 0, "ranges": []})
    assert not module(panel, "online_booking")["operational"]
    panel.ok("DELETE", f"/operating-hours/courts/{court['id']}")
    panel.ok("PATCH", f"/modalities/{modality['id']}", {"version": 1, "is_active": False})
    assert missing() == ["court_with_modality"]


def test_unknown_module(world: World) -> None:
    panel = world.panel(world.alpha)
    assert panel.error("PUT", "/modules/nada", {"enabled": True})[0] == 404


# Limites ----------------------------------------------------------------------------------


def test_court_limit(world: World) -> None:
    panel = world.panel(plan="inicial")
    courts = [panel.ok("POST", "/courts", {"name": f"Quadra {n}"}) for n in range(3)]
    fourth = {"name": "Quadra 4"}
    assert panel.error("POST", "/courts", fourth)[:2] == (403, "plan_limit_reached")
    # Só as ativas contam.
    idle = panel.ok("POST", "/courts", fourth | {"status": "maintenance"})
    activate = ("PATCH", f"/courts/{idle['id']}", {"version": 1, "status": "active"})
    assert panel.error(*activate)[1] == "plan_limit_reached"
    panel.ok("POST", f"/courts/{courts[0]['id']}/archive")
    panel.ok(*activate)
    limits = {item["key"]: item for item in panel.get("/subscription")["limits"]}
    assert limits["active_courts"] == {"key": "active_courts", "limit": 3, "used": 3}


def test_court_limit_holds_under_concurrency(world: World) -> None:
    panel = world.panel(plan="inicial")
    world.headers(panel.email)

    def create(number: int) -> int:
        status: int = panel.call("POST", "/courts", {"name": f"Quadra {number}"}).status_code
        return status

    with ThreadPoolExecutor(6) as pool:
        assert sorted(pool.map(create, range(6))) == [201, 201, 201, 403, 403, 403]
    assert len(panel.get("/courts")) == 3


def test_downgrade_keeps_everything_but_stops_growth(world: World) -> None:
    panel = world.panel()
    for number in range(4):
        panel.ok("POST", "/courts", {"name": f"Quadra {number}"})
    change_plan(world, panel.arena, "inicial")
    courts = panel.get("/courts")
    assert [court["status"] for court in courts] == ["active"] * 4
    panel.ok("PATCH", f"/courts/{courts[0]['id']}", {"version": 1, "name": "Renomeada"})
    assert panel.error("POST", "/courts", {"name": "Quinta"})[1] == "plan_limit_reached"
    features(world, panel.arena, limit_key="active_courts", limit_value=5)
    panel.ok("POST", "/courts", {"name": "Quinta"})
    features(world, panel.arena, limit_key="active_courts", limit_value=None)
    panel.ok("POST", "/courts", {"name": "Sexta"})


def test_staff_limit_counts_open_invitations(world: World) -> None:
    panel = world.panel(plan="inicial")
    # O convite do proprietário, feito pelo console, ainda está aberto.
    world.execute("UPDATE user_tokens SET used_at = now() WHERE tenant_id = :t", t=panel.arena.id)
    role = str(panel.arena.roles["reception"])
    invite = "/staff/invitations"
    first = panel.ok("POST", invite, {"email": "um@example.com", "role_id": role})
    second = {"email": "dois@example.com", "role_id": role}
    assert panel.error("POST", invite, second)[:2] == (403, "plan_limit_reached")
    # Reenviar para a mesma pessoa não ocupa outra vaga.
    first = panel.ok("POST", invite, {"email": "um@example.com", "role_id": role})
    panel.ok("DELETE", f"{invite}/{first['id']}")
    panel.ok("POST", invite, second)


# Auditoria e isolamento -------------------------------------------------------------------


def test_changing_alpha_does_not_change_beta(world: World) -> None:
    alpha, beta = world.panel(), world.panel()
    before = snapshot(world, beta.arena.id)
    alpha.ok("PUT", "/settings", SETTINGS | {"version": 1})
    alpha.ok("PUT", "/modules/recurring", {"enabled": True})
    alpha.ok("PUT", "/operating-hours", {"version": 1, "ranges": []})
    alpha.ok("PUT", "/landing/seo", {"version": 2, "seo_title": "Alpha"})
    modality = alpha.ok("POST", "/modalities", {"name": "Tênis"})["id"]
    alpha.ok("POST", "/courts", {"name": "Quadra 1", "modality_ids": [modality]})
    rules = alpha.get("/booking-rules")["default"] | {"version": 1, "buffer_minutes": 15}
    alpha.ok("PUT", "/booking-rules", rules)
    assert snapshot(world, beta.arena.id) == before
    assert world.config_version(alpha.arena) == world.config_version(beta.arena) + 7


def test_failed_change_leaves_no_trace(world: World) -> None:
    panel = world.panel()
    before = snapshot(world, panel.arena.id)
    panel.error("POST", "/modalities", {"name": "Tênis", "media_id": str(panel.arena.id)})
    panel.error("PUT", "/settings", SETTINGS | {"version": 9})
    assert snapshot(world, panel.arena.id) == before
