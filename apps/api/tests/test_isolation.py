"""Isolamento entre tenants: I1 a I11 do PLAN.md, seção 18.2.

Rotas e tabelas são percorridas automaticamente. Uma nova entra na cobertura sozinha,
e uma rota com um ID desconhecido falha até ganhar um recurso de exemplo aqui.
"""

import re
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid7

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import Connection, create_engine, text
from sqlalchemy.exc import DBAPIError, IntegrityError, ProgrammingError

from quadraai.core.config import get_settings
from quadraai.core.db import UnsafeDatabaseRole, assert_safe_role, get_engine, transaction
from quadraai.modules.identity.router import tenant_router
from quadraai.worker import runner

from .world import World

ROUTES = [route for route in tenant_router.routes if isinstance(route, APIRoute)]


@contextmanager
def as_api(tenant_id: UUID | None = None, user_id: UUID | None = None) -> Iterator[Connection]:
    with transaction("api", tenant_id=tenant_id, user_id=user_id) as session:
        yield session.connection()


def beta_resources(world: World) -> dict[str, UUID]:
    """Um recurso da Beta para cada parâmetro de rota do painel."""
    member = world.create_user((world.beta, "reception"))
    invitation: UUID = world.scalar(
        "SELECT id FROM user_tokens WHERE tenant_id = :t AND used_at IS NULL", t=world.beta.id
    )
    return {"staff_id": world.staff_id(world.beta, member), "invitation_id": invitation}


def body_for(route: APIRoute, world: World) -> dict[str, Any] | None:
    bodies: dict[str, dict[str, Any]] = {
        "invite_staff": {"email": "x@example.com", "role_id": str(world.alpha.roles["reception"])},
        "update_staff": {"status": "disabled"},
    }
    return bodies.get(route.name)


def call(world: World, route: APIRoute, path: str, email: str) -> Any:
    method = next(iter(route.methods - {"HEAD"}))
    return world.client.request(
        method, path, headers=world.headers(email), json=body_for(route, world)
    )


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r.name)
def test_i1_resource_of_another_tenant_is_404(route: APIRoute, world: World) -> None:
    params = set(re.findall(r"{(\w+)}", route.path)) - {"tenant_id"}
    if not params:
        pytest.skip("rota sem ID de recurso")
    resources = beta_resources(world)
    assert params <= resources.keys(), f"cadastre um recurso de exemplo para {params}"
    before = _snapshot(world)
    path = route.path.format(tenant_id=world.alpha.id, **resources)
    response = call(world, route, path, world.create_user((world.alpha, "owner")))
    assert response.status_code == 404
    assert _snapshot(world)[1:] == before[1:]


def _snapshot(world: World) -> tuple[Any, ...]:
    beta = world.beta.id
    return (
        None,
        world.scalar("SELECT count(*) FROM tenant_users WHERE tenant_id = :t", t=beta),
        world.scalar(
            "SELECT string_agg(id || status || role_id, ',' ORDER BY id) FROM tenant_users"
            " WHERE tenant_id = :t",
            t=beta,
        ),
        world.scalar("SELECT count(*) FROM user_tokens WHERE tenant_id = :t", t=beta),
    )


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r.name)
def test_i2_path_of_another_tenant_is_404(route: APIRoute, world: World) -> None:
    path = route.path.format(tenant_id=world.beta.id, **beta_resources(world))
    response = call(world, route, path, world.create_user((world.alpha, "owner")))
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


def test_i3_unfiltered_select_returns_only_the_context_tenant(world: World) -> None:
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
    with as_api(world.alpha.id) as db:
        assert db.scalar(text("SELECT count(*) FROM roles")) == 4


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
    assert runner.process_batch({"test.echo": lambda payload: seen.append(payload["tenant"])}) == 6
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
