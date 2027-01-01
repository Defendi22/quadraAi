"""Isolamento entre tenants: I1 a I11 do PLAN.md, seção 18.2.

Rotas e tabelas são percorridas automaticamente. Uma nova entra na cobertura sozinha,
e uma rota com um ID desconhecido falha até ganhar um recurso de exemplo aqui.
"""

import re
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid7

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import Connection, create_engine, text
from sqlalchemy.exc import DBAPIError, IntegrityError, ProgrammingError

from quadraai.core.config import get_settings
from quadraai.core.db import UnsafeDatabaseRole, assert_safe_role, get_engine, transaction
from quadraai.main import PANEL_ROUTERS
from quadraai.worker import runner

from .world import Panel, World

ROUTES = [
    route for router in PANEL_ROUTERS for route in router.routes if isinstance(route, APIRoute)
]
# Não identificam recurso de um tenant: as chaves são as mesmas para todos.
KEYS = {"module_key": "staff", "key": "staff_booked"}
SHARED_PARAMS = {"tenant_id", *KEYS}


@contextmanager
def as_api(tenant_id: UUID | None = None, user_id: UUID | None = None) -> Iterator[Connection]:
    with transaction("api", tenant_id=tenant_id, user_id=user_id) as session:
        yield session.connection()


NEXT_WEEK = (datetime.now(UTC) + timedelta(days=7)).replace(minute=0).isoformat()
PRICING_RULE = {"name": "Noite", "weekdays": [1], "start_minute": 1080, "end_minute": 1320}


@pytest.fixture(scope="session")
def beta_resources(_base_world: World) -> dict[str, str]:
    """Um recurso da Beta para cada parâmetro de rota do painel."""
    world = _base_world
    beta = world.panel(world.beta)
    member = world.create_user((world.beta, "reception"))
    modality = beta.ok("POST", "/modalities", {"name": "Futevôlei"})["id"]
    court = beta.ok("POST", "/courts", COURT | {"modality_ids": [modality]})["id"]
    service = {"name": "Aula", "kind": "class", "price_mode": "free"}
    closed = {"date": "2030-12-25", "court_id": court, "is_closed": True}
    role = {"name": "Portaria", "permissions": ["schedule.read"]}
    beta.ok("PUT", "/modules/staff", {"enabled": True})
    for arena in (world.alpha, world.beta):
        # Com o módulo ligado, a resposta depende só de quem é o domínio.
        world.panel(arena).ok("PUT", "/modules/custom_domain", {"enabled": True})
        world.panel(arena).ok("PUT", "/modules/recurring", {"enabled": True})
        world.panel(arena).ok("PUT", "/modules/finance", {"enabled": True})
    booking = {
        "court_id": court, "modality_id": modality, "duration_minutes": 60,
        "starts_at": NEXT_WEEK, "new_customer": {"name": "Rita Melo"}, "override_rules": True,
    }  # fmt: skip
    weekly = {
        "court_id": court, "modality_id": modality, "duration_minutes": 60, "start_minute": 1200,
        "starts_on": str(date.today() + timedelta(days=3)), "new_customer": {"name": "Ivo Sá"},
    }  # fmt: skip
    block = {
        "court_ids": [court], "reason": "Reforma",
        "starts_at": "2028-06-01T10:00Z", "ends_at": "2028-06-01T12:00Z",
    }  # fmt: skip
    domains = beta.ok("POST", "/domains", {"hostname": "arenabeta.com.br"})["items"]
    # Antes de a quadra fechar, porque o horário fixo não aceita sair das regras.
    recurring = beta.ok("POST", "/recurring", weekly)["id"]
    beta.ok("PUT", f"/operating-hours/courts/{court}", {"version": 0, "ranges": []})
    beta.ok("PUT", f"/booking-rules/courts/{court}", {"version": 0, "buffer_minutes": 10})
    reservation = beta.ok("POST", "/reservations", booking)["id"]
    account = beta.ok("POST", f"/reservations/{reservation}/payments", PAYMENT)
    return {
        "staff_id": str(world.staff_id(world.beta, member)),
        "invitation_id": str(
            world.scalar(
                "SELECT id FROM user_tokens WHERE tenant_id = :t AND used_at IS NULL",
                t=world.beta.id,
            )
        ),
        "role_id": beta.ok("POST", "/roles", role)["id"],
        "media_id": world.media(world.beta),
        "modality_id": modality,
        "court_id": court,
        "facility_id": beta.ok("POST", "/facilities", {"name": "Vestiário"})["id"],
        "service_id": beta.ok("POST", "/services", service)["id"],
        "special_date_id": beta.ok("POST", "/special-dates", closed)["id"],
        "rule_id": beta.ok("POST", "/pricing-rules", PRICING_RULE | {"price_cents": 9000})["id"],
        "customer_id": beta.ok("POST", "/customers", {"name": "Joana Lima"})["id"],
        "section_id": beta.get("/landing/sections")["items"][0]["id"],
        "reservation_id": reservation,
        "payment_id": account["entries"][0]["id"],
        "recurring_id": recurring,
        "blocked_period_id": beta.ok("POST", "/blocked-periods", block)[0]["id"],
        "domain_id": next(item["id"] for item in domains if item["kind"] == "custom"),
    }


COURT = {"name": "Quadra 1", "base_price_cents": 10000}
PAYMENT = {"method": "cash", "amount_cents": 1, "paid_on": str(date.today() - timedelta(days=1))}
# Corpo válido de cada rota com ID, para a resposta depender só do recurso.
BODIES: dict[str, dict[str, Any]] = {
    "update_staff": {"status": "disabled"},
    "update_role": {"version": 1, "name": "Invadida"},
    "update_media": {"alt_text": "Invadida"},
    "update_modality": {"version": 1, "name": "Invadida"},
    "update_facility": {"version": 1, "name": "Invadida"},
    "update_service": {"version": 1, "name": "Invadida"},
    "update_court": {"version": 1, "name": "Invadida"},
    "update_court_hours": {"version": 1, "ranges": []},
    "update_court_rules": {"version": 1, "buffer_minutes": 30},
    "update_pricing_rule": {"version": 1, "price_cents": 1},
    "update_section": {"version": 1, "enabled": False},
    "update_customer": {"version": 1, "name": "Invadida"},
    "anonymize_customer": {"version": 1},
    "update_reservation": {"version": 1, "internal_notes": "Invadida"},
    "reject_reservation": {},
    "reschedule_reservation": {
        "version": 1,
        "court_id": str(uuid7()),
        "starts_at": NEXT_WEEK,
        "duration_minutes": 60,
    },
    "cancel_reservation": {"reason": "Invadida"},
    "end_recurring": {},
    "record_payment": PAYMENT,
    "record_refund": PAYMENT,
    "close_account": {"closed": True},
    "void_payment": {"reason": "Invadida"},
    "mark_skips_seen": {"dates": ["2030-01-01"]},
}


def call(world: World, route: APIRoute, path: str, email: str) -> Any:
    method = next(iter(route.methods - {"HEAD"}))
    # Sem a chave, as rotas que a exigem parariam antes de olhar o recurso.
    headers = world.headers(email) | {"Idempotency-Key": str(uuid7())}
    return world.client.request(method, path, headers=headers, json=BODIES.get(route.name))


def id_params(route: APIRoute) -> set[str]:
    return set(re.findall(r"{(\w+)}", route.path)) - SHARED_PARAMS


@pytest.mark.parametrize("route", [r for r in ROUTES if id_params(r)], ids=lambda r: r.name)
def test_i1_resource_of_another_tenant_is_404(
    route: APIRoute, world: World, beta_resources: dict[str, str]
) -> None:
    params = id_params(route)
    assert params <= beta_resources.keys(), f"cadastre um recurso de exemplo para {params}"
    before = snapshot(world, world.beta.id)
    path = route.path.format(
        tenant_id=world.alpha.id, module_key="staff", key="staff_booked", **beta_resources
    )
    response = call(world, route, path, world.member(world.alpha, "owner"))
    assert response.status_code == 404, response.text
    assert snapshot(world, world.beta.id) == before


def snapshot(world: World, tenant_id: UUID) -> dict[str, str]:
    """Resumo de todas as linhas do tenant, em todas as tabelas."""
    parts = [
        f"SELECT '{table}' AS name, md5(string_agg(x::text, '|' ORDER BY x::text)) AS digest"
        f" FROM {table} x WHERE tenant_id = :t"
        for table in tenant_tables(world)
    ]
    parts.append("SELECT 'tenants', md5(x::text) FROM tenants x WHERE id = :t")
    with world.engine.connect() as db:
        rows = db.execute(text(" UNION ALL ".join(parts)), {"t": tenant_id})
        return {row.name: row.digest for row in rows}


def _foreign_ids(panel: Panel, ids: dict[str, str]) -> list[tuple[str, str, dict[str, Any], str]]:
    """Escritas da Alpha que citam, no corpo, um recurso da Beta: (método, rota, corpo, campo)."""
    settings = panel.get("/settings")
    branding = panel.get("/branding")
    look = {key: branding[key] for key in ("primary_color", "secondary_color", "font_key")}
    hero, about = panel.get("/landing/sections")["items"][:2]
    service = {"name": "Aula", "kind": "class", "price_mode": "free"}
    price = PRICING_RULE | {"price_cents": 9000}
    media, court, modality = ids["media_id"], ids["court_id"], ids["modality_id"]
    when = {"starts_at": "2030-01-07T20:00:00-03:00", "duration_minutes": 60}
    own = panel.ok("POST", "/modalities", {"name": "Vôlei"})["id"]
    own_court = panel.ok("POST", "/courts", {"name": "Quadra da Alpha", "modality_ids": [own]})
    slot = {
        "court_id": own_court["id"], "modality_id": own, "duration_minutes": 60,
        "starts_at": NEXT_WEEK, "override_rules": True,
    }  # fmt: skip
    fixed = {
        "court_id": own_court["id"], "modality_id": own, "duration_minutes": 60,
        "start_minute": 1200, "starts_on": str(date.today() + timedelta(days=3)),
    }  # fmt: skip
    play = slot | {"customer_id": panel.ok("POST", "/customers", {"name": "Caio Reis"})["id"]}
    weekly = fixed | {"customer_id": play["customer_id"]}
    block = {"starts_at": "2028-06-01T10:00Z", "ends_at": "2028-06-01T12:00Z", "reason": "Obra"}
    return [
        ("POST", "/staff/invitations", {"email": "k@example.com", "role_id": ids["role_id"]},
         "role_id"),
        ("PUT", "/branding", look | {"version": branding["version"], "logo_media_id": media},
         "logo_media_id"),
        ("PUT", "/branding", look | {"version": branding["version"], "favicon_media_id": media},
         "favicon_media_id"),
        ("PUT", "/landing/seo", {"version": settings["version"], "seo_image_id": media},
         "seo_image_id"),
        ("POST", "/landing/preview", {"branding": look | {"logo_media_id": media}},
         "logo_media_id"),
        ("POST", "/landing/preview",
         {"section": {"id": hero["id"], "content": {"image_id": media}}}, "content.image_ids"),
        ("PATCH", f"/landing/sections/{hero['id']}",
         {"version": hero["version"], "content": {"image_id": media}}, "content.image_ids"),
        ("PATCH", f"/landing/sections/{about['id']}",
         {"version": about["version"], "content": {"image_ids": [media]}}, "content.image_ids"),
        ("POST", "/modalities", {"name": "Invasora", "media_id": media}, "media_id"),
        ("POST", "/services", service | {"media_ids": [media]}, "media_ids"),
        ("POST", "/courts", {"name": "Invasora", "media_ids": [media]}, "media_ids"),
        ("POST", "/courts", {"name": "Invasora", "modality_ids": [modality]}, "modality_ids"),
        ("POST", "/special-dates", {"date": "2030-01-01", "court_id": court, "is_closed": True},
         "court_id"),
        ("POST", "/pricing-rules", price | {"court_id": court}, "court_id"),
        ("POST", "/pricing-rules", price | {"modality_id": modality}, "modality_id"),
        ("POST", "/pricing-rules/simulate", when | {"court_id": court}, "court_id"),
        ("POST", "/reservations", play | {"court_id": court}, "court_id"),
        ("POST", "/reservations", play | {"modality_id": modality}, "modality_id"),
        ("POST", "/reservations", play | {"customer_id": ids["customer_id"]}, "customer_id"),
        ("POST", "/reservations/quote", slot | {"court_id": court}, "court_id"),
        ("POST", "/reservations/quote", slot | {"modality_id": modality}, "modality_id"),
        ("POST", "/recurring", weekly | {"court_id": court}, "court_id"),
        ("POST", "/recurring", weekly | {"modality_id": modality}, "modality_id"),
        ("POST", "/recurring", weekly | {"customer_id": ids["customer_id"]}, "customer_id"),
        ("POST", "/recurring/preview", fixed | {"court_id": court}, "court_id"),
        ("POST", "/recurring/preview", fixed | {"modality_id": modality}, "modality_id"),
        ("POST", "/blocked-periods", block | {"court_ids": [court]}, "court_ids"),
        ("GET", f"/schedule?from=2030-01-07&to=2030-01-07&court_id={court}", None, "court_id"),
        ("GET", f"/availability?date=2030-01-07&modality_id={modality}", None, "modality_id"),
        ("GET", f"/pricing-rules/week?start=2030-01-07&court_id={court}", None, "court_id"),
    ]  # fmt: skip


def test_i1_body_cannot_reference_another_tenant(
    world: World, beta_resources: dict[str, str]
) -> None:
    alpha = world.panel(world.alpha)
    calls = _foreign_ids(alpha, beta_resources)
    before = [snapshot(world, arena.id) for arena in (world.alpha, world.beta)]
    for method, path, body, field in calls:
        status, _, fields = alpha.error(method, path, body)
        assert (status, list(fields)) == (422, [field]), path
    assert [snapshot(world, arena.id) for arena in (world.alpha, world.beta)] == before


def test_i1_order_cannot_include_another_tenant(
    world: World, beta_resources: dict[str, str]
) -> None:
    alpha = world.panel(world.alpha)
    before = snapshot(world, world.beta.id)
    for path, key in (
        ("/courts/order", "court_id"), ("/modalities/order", "modality_id"),
        ("/facilities/order", "facility_id"), ("/services/order", "service_id"),
        ("/landing/sections/order", "section_id"),
    ):  # fmt: skip
        assert alpha.error("PUT", path, {"ids": [beta_resources[key]]})[0] == 409
    assert snapshot(world, world.beta.id) == before


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r.name)
def test_i2_path_of_another_tenant_is_404(
    route: APIRoute, world: World, beta_resources: dict[str, str]
) -> None:
    path = route.path.format(
        tenant_id=world.beta.id, module_key="staff", key="staff_booked", **beta_resources
    )
    response = call(world, route, path, world.member(world.alpha, "owner"))
    assert response.status_code == 404
    assert response.json()["code"] == "not_found"


def tenant_tables(world: World) -> list[str]:
    with world.engine.connect() as db:
        return list(
            db.scalars(
                text(
                    "SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid"
                    " WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')"
                    " AND a.attname = 'tenant_id' AND NOT a.attisdropped ORDER BY 1"
                )
            )
        )


# A API só insere no outbox, então não há leitura a testar.
WRITE_ONLY = {"outbox_events"}


def test_i3_unfiltered_select_returns_only_the_context_tenant(
    world: World, beta_resources: dict[str, str]
) -> None:
    tables = tenant_tables(world)
    assert len(tables) >= 10
    for table in tables:
        if table in WRITE_ONLY:
            with as_api(world.alpha.id) as db, pytest.raises(ProgrammingError):
                db.execute(text(f"SELECT 1 FROM {table}"))
            continue
        with as_api(world.alpha.id) as db:
            seen = set(db.scalars(text(f"SELECT tenant_id FROM {table}")))
        assert seen <= {world.alpha.id}, table
    # Garante que o teste não passa só porque as tabelas estão vazias.
    with as_api(world.beta.id) as db:
        assert db.scalar(text("SELECT count(*) FROM courts")) == 1
        assert db.scalar(text("SELECT count(*) FROM tenant_landing_sections")) == 12


def test_i4_without_context_nothing_is_visible(world: World) -> None:
    for table in [*tenant_tables(world), "tenants", "users", "auth_sessions", "platform_admins"]:
        if table in WRITE_ONLY:
            continue
        with as_api() as db:
            assert db.scalar(text(f"SELECT count(*) FROM {table}")) == 0, table


def test_i5_cannot_write_into_another_tenant(world: World) -> None:
    with pytest.raises(ProgrammingError, match="row-level security"), as_api(world.alpha.id) as db:
        db.execute(
            text("INSERT INTO roles (tenant_id, name) VALUES (:t, 'Invasora')"),
            {"t": world.beta.id},
        )
    with as_api(world.alpha.id) as db:
        changed = db.execute(
            text("UPDATE roles SET name = 'x' WHERE tenant_id = :t"), {"t": world.beta.id}
        )
        assert changed.rowcount == 0
    with pytest.raises(ProgrammingError, match="row-level security"), as_api(world.alpha.id) as db:
        db.execute(text("UPDATE roles SET tenant_id = :t"), {"t": world.beta.id})


def test_i6_foreign_key_cannot_cross_tenants(world: World) -> None:
    user_id = world.scalar(
        "SELECT id FROM users WHERE email = :e", e=world.create_user((world.beta, "admin"))
    )
    with pytest.raises(IntegrityError, match="foreign key"), as_api(world.alpha.id) as db:
        db.execute(
            text("INSERT INTO tenant_users (tenant_id, user_id, role_id) VALUES (:t, :u, :r)"),
            {"t": world.alpha.id, "u": user_id, "r": world.beta.roles["owner"]},
        )


@pytest.mark.parametrize("column", ["court_id", "reservation_id", "blocked_period_id"])
def test_i6_allocation_cannot_cross_tenants(
    column: str, world: World, beta_resources: dict[str, str]
) -> None:
    """Um tenant não ocupa a quadra, a reserva nem o bloqueio de outro."""
    panel = world.panel(world.alpha)
    values = {"court_id": panel.ok("POST", "/courts", {"name": f"Só {column}"})["id"]}
    values |= {column: beta_resources[column]}
    if column == "court_id":
        values["reservation_id"] = beta_resources["reservation_id"]
    names = ", ".join(values)
    marks = ", ".join(f":{name}" for name in values)
    with pytest.raises(IntegrityError, match="foreign key"), as_api(world.alpha.id) as db:
        db.execute(
            text(
                f"INSERT INTO court_allocations (tenant_id, {names}, period) VALUES"
                f" (:t, {marks}, tstzrange('2029-01-01', '2029-01-02'))"
            ),
            values | {"t": world.alpha.id},
        )


def test_i7_context_does_not_leak_through_the_pool(world: World) -> None:
    url = get_settings().api_database_url.get_secret_value()
    engine = create_engine(url, pool_size=1, max_overflow=0)
    pids = set()
    for tenant in (world.alpha.id, None, world.beta.id, None):
        with engine.begin() as db:
            pids.add(db.scalar(text("SELECT pg_backend_pid()")))
            if tenant:
                db.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tenant)})
            seen = set(db.scalars(text("SELECT tenant_id FROM roles")))
            assert seen == ({tenant} if tenant else set())
    engine.dispose()
    assert len(pids) == 1, "o teste precisa reutilizar a mesma conexão"


def test_i7_concurrent_requests_do_not_mix(world: World) -> None:
    users = [
        (arena, world.headers(world.create_user((arena, "owner"))))
        for arena in (world.alpha, world.beta)
    ]

    def fetch(index: int) -> bool:
        arena, headers = users[index % 2]
        response = world.client.get(f"/api/v1/tenants/{arena.id}/context", headers=headers)
        return bool(response.json()["tenant"]["id"] == str(arena.id))

    with ThreadPoolExecutor(8) as pool:
        assert all(pool.map(fetch, range(40)))


def test_i8_every_tenant_table_is_protected(world: World) -> None:
    with world.engine.connect() as db:
        for table in tenant_tables(world):
            enabled = db.scalar(
                text("SELECT relrowsecurity FROM pg_class WHERE oid = CAST(:t AS regclass)"),
                {"t": table},
            )
            policies = db.scalar(
                text("SELECT count(*) FROM pg_policies WHERE tablename = :t"), {"t": table}
            )
            assert enabled, f"{table} está sem RLS"
            assert policies, f"{table} está sem política"

        # Toda FK entre tabelas de tenant precisa levar tenant_id junto.
        loose = db.execute(
            text(
                """
                SELECT c.conrelid::regclass::text, c.conname FROM pg_constraint c
                WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
                  AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.confrelid
                              AND a.attname = 'tenant_id' AND NOT a.attisdropped)
                  AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid
                              AND a.attname = 'tenant_id' AND NOT a.attisdropped)
                  AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid
                              AND a.attname = 'tenant_id' AND a.attnum = ANY (c.conkey))
                """
            )
        ).all()
        assert loose == []


@pytest.mark.parametrize("role", ["api", "worker", "platform"])
def test_i9_application_roles_are_safe(world: World, role: Any) -> None:
    assert_safe_role(get_engine(role))


def test_i9_owner_is_refused(world: World) -> None:
    with pytest.raises(UnsafeDatabaseRole):
        assert_safe_role(world.engine)


def test_i10_worker_keeps_events_apart(world: World) -> None:
    world.execute("DELETE FROM outbox_events")
    for _ in range(3):
        for arena in (world.alpha, world.beta):
            world.execute(
                "INSERT INTO outbox_events (tenant_id, type, payload)"
                " VALUES (:t, 'test.echo', jsonb_build_object('tenant', CAST(:t AS text)))",
                t=arena.id,
            )
    seen: list[str] = []
    pairs: list[bool] = []

    def echo(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
        seen.append(payload["tenant"])
        pairs.append(payload["tenant"] == str(tenant_id))

    done = 0
    while count := runner.process_batch({"test.echo": echo}):
        done += count
    assert done == 6
    assert all(pairs)
    assert sorted(seen) == sorted([str(world.alpha.id)] * 3 + [str(world.beta.id)] * 3)
    assert world.scalar("SELECT count(*) FROM outbox_events WHERE status = 'done'") == 6


def test_i11_user_in_two_arenas_sees_each_one_apart(world: World) -> None:
    email = world.create_user((world.alpha, "admin"), (world.beta, "reception"))
    headers = world.headers(email)
    names = {t["name"] for t in world.client.get("/api/v1/me", headers=headers).json()["tenants"]}
    assert names == {"Arena Alpha", "Arena Beta"}

    alpha = world.client.get(f"/api/v1/tenants/{world.alpha.id}/context", headers=headers).json()
    beta = world.client.get(f"/api/v1/tenants/{world.beta.id}/context", headers=headers).json()
    assert alpha["tenant"]["name"] == "Arena Alpha"
    assert beta["tenant"]["name"] == "Arena Beta"
    assert "staff.manage" in alpha["permissions"]
    assert "staff.manage" not in beta["permissions"]


# Barreiras específicas dos papéis -----------------------------------------------------------


def test_api_role_cannot_read_password_hashes(world: World) -> None:
    with pytest.raises(ProgrammingError, match="permission denied"), as_api(world.alpha.id) as db:
        db.execute(text("SELECT password_hash FROM users"))


def test_audit_log_is_append_only(world: World) -> None:
    for statement in ("UPDATE audit_logs SET action = 'x'", "DELETE FROM audit_logs"):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            as_api(world.alpha.id) as db,
        ):
            db.execute(text(statement))


def test_tenant_cannot_change_its_own_status_or_plan(world: World) -> None:
    for statement in (
        "UPDATE tenants SET status = 'active'",
        "UPDATE subscriptions SET status = 'active'",
        "DELETE FROM tenant_features",
    ):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            as_api(world.alpha.id) as db,
        ):
            db.execute(text(statement))


def test_api_cannot_promote_a_platform_admin(world: World) -> None:
    with pytest.raises(DBAPIError, match="permission denied"), as_api(user_id=uuid7()) as db:
        db.execute(
            text("INSERT INTO platform_admins (user_id, totp_secret_encrypted) VALUES (:u, 'x')"),
            {"u": uuid7()},
        )
