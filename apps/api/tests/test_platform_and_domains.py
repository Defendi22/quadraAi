from uuid import uuid7

import pytest

from quadraai.modules.domains.hostnames import normalize_hostname
from quadraai.modules.platform.router import router as platform_router

from .world import PASSWORD, World


def site(world: World, host: str | None) -> tuple[int, dict[str, object]]:
    response = world.client.get("/api/public/site", headers={"X-Tenant-Host": host} if host else {})
    return response.status_code, response.json()


def test_platform_routes_are_hidden_from_tenant_users(world: World) -> None:
    headers = world.headers(world.create_user((world.alpha, "owner")))
    for route in platform_router.routes:
        path = route.path.replace("{tenant_id}", str(world.alpha.id))  # type: ignore[attr-defined]
        method = next(iter(route.methods))  # type: ignore[attr-defined]
        assert world.client.request(method, path).status_code == 401
        response = world.client.request(method, path, headers=headers, json={})
        # 422 antes da autorização revelaria o formato da rota.
        assert response.status_code == 404, f"{method} {path}"


def test_new_arena_is_ready_without_deploy(world: World) -> None:
    arena = world.create_arena("Arena Nova")
    status, body = site(world, f"{arena.slug}.localhost")
    assert status == 200
    assert (body["name"], body["is_published"]) == ("Arena Nova", False)
    assert len(arena.roles) == 4
    assert world.scalar("SELECT count(*) FROM tenant_modules WHERE tenant_id = :t", t=arena.id) == 1


@pytest.mark.parametrize(
    "field,value",
    [("slug", "app"), ("slug", "Arena"), ("slug", "a"), ("slug", "a--b"), ("timezone", "Marte/X"),
     ("owner_email", "x"), ("tenant_id", "qualquer")],
)  # fmt: skip
def test_create_arena_validates_input(world: World, field: str, value: str) -> None:
    body = {
        "name": "Arena X", "slug": "arena-x", "plan_id": world.plan_id(),
        "owner_email": "x@example.com",
    } | {field: value}  # fmt: skip
    response = world.client.post("/api/platform/tenants", headers=world.admin_headers, json=body)
    assert response.status_code == 422 and field in response.json()["fields"]


def test_slug_in_use_is_a_clear_conflict(world: World) -> None:
    response = world.client.post(
        "/api/platform/tenants",
        headers=world.admin_headers,
        json={"name": "Outra", "slug": "arenaalpha", "plan_id": world.plan_id(),
              "owner_email": "o@example.com"},
    )  # fmt: skip
    assert (response.status_code, response.json()["code"]) == (409, "slug_taken")


def test_suspend_and_reactivate_keep_everything(world: World) -> None:
    arena = world.create_arena("Arena Suspensa")
    owner = world.headers(world.create_user((arena, "owner")))
    host = f"{arena.slug}.localhost"
    base = f"/api/platform/tenants/{arena.id}"
    panel = f"/api/v1/tenants/{arena.id}"
    admin = world.admin_headers

    wrong = world.client.post(
        f"{base}/suspend", headers=admin, json={"reason": "teste", "password": "senha-errada"}
    )
    assert wrong.status_code == 403
    assert site(world, host)[0] == 200

    body = {"reason": "Falta de pagamento", "password": PASSWORD}
    suspended = world.client.post(f"{base}/suspend", headers=admin, json=body).json()
    assert suspended["status"] == "suspended"
    assert suspended["history"][0]["reason"] == "Falta de pagamento"
    assert site(world, host)[1]["code"] == "tenant_suspended"
    # O painel segue em modo consulta.
    assert world.client.get(f"{panel}/staff", headers=owner).status_code == 200
    invite = {"email": "s@example.com", "role_id": str(arena.roles["reception"])}
    blocked = world.client.post(f"{panel}/staff/invitations", headers=owner, json=invite)
    assert blocked.json()["code"] == "tenant_suspended"
    assert world.client.post(f"{base}/suspend", headers=admin, json=body).status_code == 409

    world.client.post(f"{base}/reactivate", headers=admin, json={"reason": "Pagamento em dia"})
    assert site(world, host)[0] == 200
    assert (
        world.client.post(f"{panel}/staff/invitations", headers=owner, json=invite).status_code
        == 201
    )


def test_tenant_list_searches_and_pages(world: World) -> None:
    get = lambda q: world.client.get(  # noqa: E731
        f"/api/platform/tenants?{q}", headers=world.admin_headers
    ).json()
    assert [t["name"] for t in get("search=alph")["items"]] == ["Arena Alpha"]
    assert get("search=%25")["items"] == []
    first = get("limit=1")
    second = get(f"limit=1&cursor={first['next_cursor']}")
    assert first["items"][0]["id"] != second["items"][0]["id"]
    assert (
        world.client.get(
            f"/api/platform/tenants/{uuid7()}", headers=world.admin_headers
        ).status_code
        == 404
    )


def test_console_shows_which_arenas_have_no_owner(world: World) -> None:
    def console() -> tuple[int, dict[str, bool]]:
        base = "/api/platform/tenants"
        counts = world.client.get(f"{base}/counts", headers=world.admin_headers).json()
        items = world.client.get(base, headers=world.admin_headers).json()["items"]
        return counts["without_owner"], {item["id"]: item["has_owner"] for item in items}

    before, _ = console()
    arena = world.create_arena("Arena Sem Dono")
    world.create_user((arena, "admin"))
    waiting, owners = console()
    assert (waiting, owners[str(arena.id)]) == (before + 1, False)

    world.create_user((arena, "owner"))
    waiting, owners = console()
    assert (waiting, owners[str(arena.id)]) == (before, True)


def test_each_host_loads_its_own_arena(world: World) -> None:
    assert site(world, "arenaalpha.localhost")[1]["name"] == "Arena Alpha"
    assert site(world, "arenabeta.localhost")[1]["name"] == "Arena Beta"
    assert site(world, "ArenaAlpha.LOCALHOST.:8080")[1]["name"] == "Arena Alpha"


@pytest.mark.parametrize("host", [None, "", "outra.localhost", "app.localhost", "[::1]", "a b"])
def test_unknown_host_never_falls_back_to_a_tenant(world: World, host: str | None) -> None:
    status, body = site(world, host)
    assert (status, body["code"]) == (404, "tenant_not_found")


def test_plain_host_header_is_ignored(world: World) -> None:
    response = world.client.get("/api/public/site", headers={"Host": "arenaalpha.localhost"})
    assert response.status_code == 404


def test_custom_domain_becomes_canonical_and_pending_does_not_resolve(world: World) -> None:
    arena = world.create_arena("Arena Dominio")
    world.panel(arena).ok("PUT", "/modules/custom_domain", {"enabled": True})
    world.execute(
        "INSERT INTO tenant_domains (tenant_id, hostname, kind, status)"
        " VALUES (:t, 'www.arenadominio.com.br', 'custom', 'pending_verification')",
        t=arena.id,
    )
    assert site(world, "www.arenadominio.com.br")[0] == 404
    world.execute("UPDATE tenant_domains SET is_primary = false WHERE tenant_id = :t", t=arena.id)
    world.execute(
        "UPDATE tenant_domains SET status = 'active', is_primary = true"
        " WHERE hostname = 'www.arenadominio.com.br'"
    )
    assert site(world, "www.arenadominio.com.br")[1]["is_canonical_host"] is True
    body = site(world, f"{arena.slug}.localhost")[1]
    assert body["is_canonical_host"] is False
    assert "www.arenadominio.com.br" in str(body["canonical_url"])


@pytest.mark.parametrize(
    "raw,expected",
    [("WWW.Arena.com.br", "www.arena.com.br"), ("arena.com.br.", "arena.com.br"),
     ("arena.com.br:443", "arena.com.br"), ("são-paulo.com.br", "xn--so-paulo-rza.com.br"),
     ("", None), ("a" * 300, None), ("a/b.com", None)],
)  # fmt: skip
def test_normalize_hostname(raw: str, expected: str | None) -> None:
    assert normalize_hostname(raw) == expected


def test_arena_sees_the_suspension_but_not_the_internal_note(world: World) -> None:
    arena = world.create_arena("Arena Com Nota")
    owner = world.headers(world.create_user((arena, "owner")))
    response = world.client.post(
        f"/api/platform/tenants/{arena.id}/suspend",
        headers=world.admin_headers,
        json={"reason": "Nota interna sigilosa", "password": PASSWORD},
    )
    assert response.status_code == 200

    history = world.client.get(f"/api/v1/tenants/{arena.id}/audit-logs", headers=owner)
    entry = next(i for i in history.json()["items"] if i["action"] == "tenant.suspended")
    assert (entry["changes"], entry["actor_user_id"]) == ({}, None)
    assert "sigilosa" not in history.text


def test_inviting_an_owner_needs_the_password_and_warns_the_others(world: World) -> None:
    arena = world.create_arena("Arena Convidada")
    owner = world.create_user((arena, "owner"))
    world.create_user((arena, "admin"))
    world.execute("DELETE FROM outbox_events WHERE tenant_id = :t", t=arena.id)
    url = f"/api/platform/tenants/{arena.id}/owner-invitation"
    events = (
        "SELECT json_agg(json_build_array(type, payload->>'to') ORDER BY id) FROM outbox_events"
        " WHERE tenant_id = :t AND type IN ('email.invitation', 'email.owner_invited')"
    )

    body = {"email": "nova@example.com", "password": "senha-errada"}
    assert world.client.post(url, headers=world.admin_headers, json=body).status_code == 403
    assert world.scalar(events, t=arena.id) is None

    body["password"] = PASSWORD
    assert world.client.post(url, headers=world.admin_headers, json=body).status_code == 200
    assert world.scalar(events, t=arena.id) == [
        ["email.invitation", "nova@example.com"], ["email.owner_invited", owner],
    ]  # fmt: skip
