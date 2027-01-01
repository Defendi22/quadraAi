import re
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid7

import pytest
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute

from quadraai.core import security
from quadraai.main import PANEL_ROUTERS
from quadraai.modules.identity.permissions import ALL_PERMISSIONS, ROLE_TEMPLATES

from .test_auth import last_event, login
from .world import PASSWORD, World

ROUTES = [
    route for router in PANEL_ROUTERS for route in router.routes if isinstance(route, APIRoute)
]


def declared_permissions(dependant: Dependant) -> list[frozenset[str] | None]:
    found = []
    if hasattr(dependant.call, "required_permissions"):
        found.append(dependant.call.required_permissions)
    for child in dependant.dependencies:
        found += declared_permissions(child)
    return found


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r.name)
def test_every_panel_route_declares_its_permission(route: APIRoute) -> None:
    declared = declared_permissions(route.dependant)
    assert len(declared) == 1, f"{route.path} precisa usar require() ou member()"
    assert declared[0] is None or (declared[0] and declared[0] <= ALL_PERMISSIONS)


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r.name)
@pytest.mark.parametrize("role", [t.key for t in ROLE_TEMPLATES])
def test_permission_matrix(route: APIRoute, role: str, world: World) -> None:
    accepted = declared_permissions(route.dependant)[0]
    template = next(t for t in ROLE_TEMPLATES if t.key == role)
    allowed = accepted is None or bool(accepted & template.permissions)
    names = set(re.findall(r"{(\w+)}", route.path)) - {"tenant_id"}
    path = route.path.format(tenant_id=world.alpha.id, **dict.fromkeys(names, uuid7()))
    response = world.client.request(
        next(iter(route.methods)),
        path,
        headers=world.headers(world.member(world.alpha, role)),
    )
    # Sem corpo, quem tem acesso recebe 422 ou 404. A permissão é conferida antes de tudo.
    denied = response.status_code == 403 and response.json()["code"] == "permission_denied"
    assert denied != allowed, response.text


def test_catalog_matches_the_code(world: World) -> None:
    keys = world.scalar("SELECT array_agg(key) FROM permissions")
    assert set(keys) == ALL_PERMISSIONS


def test_removed_staff_loses_access_on_the_next_request(world: World) -> None:
    arena = world.create_arena("Arena Equipe")
    owner = world.headers(world.create_user((arena, "owner")))
    email = world.create_user((arena, "reception"))
    member = world.headers(email)
    url = f"/api/v1/tenants/{arena.id}"
    assert world.client.get(f"{url}/context", headers=member).status_code == 200
    response = world.client.patch(
        f"{url}/staff/{world.staff_id(arena, email)}", headers=owner, json={"status": "disabled"}
    )
    assert response.json()["status"] == "disabled"
    assert world.client.get(f"{url}/context", headers=member).status_code == 404


def test_nobody_escalates_privileges(world: World) -> None:
    arena = world.create_arena("Arena Escalada")
    owner_email = world.create_user((arena, "owner"))
    admin_email = world.create_user((arena, "admin"))
    admin = world.headers(admin_email)
    url = f"/api/v1/tenants/{arena.id}/staff"
    owner_role = str(arena.roles["owner"])

    own = world.client.patch(
        f"{url}/{world.staff_id(arena, admin_email)}", headers=admin, json={"role_id": owner_role}
    )
    invite = world.client.post(
        f"{url}/invitations", headers=admin, json={"email": "z@example.com", "role_id": owner_role}
    )
    demote = world.client.patch(
        f"{url}/{world.staff_id(arena, owner_email)}", headers=admin, json={"status": "disabled"}
    )
    assert [own.status_code, invite.status_code, demote.status_code] == [403, 403, 403]


def test_role_of_another_tenant_is_not_accepted(world: World) -> None:
    owner = world.headers(world.create_user((world.alpha, "owner")))
    response = world.client.post(
        f"/api/v1/tenants/{world.alpha.id}/staff/invitations",
        headers=owner,
        json={"email": "k@example.com", "role_id": str(world.beta.roles["reception"])},
    )
    assert response.status_code == 422 and "role_id" in response.json()["fields"]


def test_two_owners_cannot_remove_each_other_at_once(world: World) -> None:
    arena = world.create_arena("Arena Dois Donos")
    emails = [world.create_user((arena, "owner")) for _ in range(2)]
    headers = [world.headers(email) for email in emails]
    ids = [world.staff_id(arena, email) for email in emails]

    def disable(index: int) -> int:
        return world.client.patch(
            f"/api/v1/tenants/{arena.id}/staff/{ids[1 - index]}",
            headers=headers[index],
            json={"status": "disabled"},
        ).status_code

    with ThreadPoolExecutor(2) as pool:
        list(pool.map(disable, range(2)))
    active = world.scalar(
        "SELECT count(*) FROM tenant_users WHERE tenant_id = :t AND status = 'active'", t=arena.id
    )
    assert active == 1


def test_invitation_for_a_new_person(world: World) -> None:
    arena = world.create_arena("Arena Convite")
    owner = world.headers(world.create_user((arena, "owner")))
    url = f"/api/v1/tenants/{arena.id}/staff/invitations"
    body = {"email": "Nova.Pessoa@Example.com", "role_id": str(arena.roles["reception"])}
    assert world.client.post(url, headers=owner, json=body).status_code == 201
    event = last_event(world, "email.invitation")
    assert event["to"] == "nova.pessoa@example.com"
    token = security.decrypt(event["token_encrypted"])

    base = "/api/v1/auth/invitations"
    preview = world.client.post(f"{base}/preview", json={"token": token}).json()
    assert preview == {
        "tenant_name": "Arena Convite", "email": "nova.pessoa@example.com", "has_account": False,
    }  # fmt: skip
    missing_name = world.client.post(f"{base}/accept", json={"token": token, "password": PASSWORD})
    assert missing_name.status_code == 422 and "name" in missing_name.json()["fields"]
    accept = {"token": token, "name": "Nova Pessoa", "password": "saque-por-cima"}
    assert world.client.post(f"{base}/accept", json=accept).status_code == 204
    assert world.client.post(f"{base}/accept", json=accept).status_code == 410
    assert login(world, "nova.pessoa@example.com", "saque-por-cima").status_code == 200
    # Quem já é da equipe não recebe outro convite.
    assert world.client.post(url, headers=owner, json=body).status_code == 409


def test_invitation_for_an_existing_account_needs_its_password(world: World) -> None:
    arena = world.create_arena("Arena Segunda")
    email = world.create_user((world.alpha, "admin"))
    owner = world.headers(world.create_user((arena, "owner")))
    world.client.post(
        f"/api/v1/tenants/{arena.id}/staff/invitations",
        headers=owner,
        json={"email": email, "role_id": str(arena.roles["finance"])},
    )
    token = security.decrypt(last_event(world, "email.invitation")["token_encrypted"])
    accept = "/api/v1/auth/invitations/accept"
    wrong = world.client.post(accept, json={"token": token, "password": "outra-senha-qualquer"})
    assert wrong.status_code == 401
    assert world.client.post(accept, json={"token": token, "password": PASSWORD}).status_code == 204
    me = world.client.get("/api/v1/me", headers=world.headers(email)).json()
    assert len(me["tenants"]) == 2


def test_new_invitation_replaces_the_previous_one(world: World) -> None:
    arena = world.create_arena("Arena Reenvio")
    owner = world.headers(world.create_user((arena, "owner")))
    url = f"/api/v1/tenants/{arena.id}/staff/invitations"
    body = {"email": "duas@example.com", "role_id": str(arena.roles["reception"])}
    world.client.post(url, headers=owner, json=body)
    old = security.decrypt(last_event(world, "email.invitation")["token_encrypted"])
    second = world.client.post(url, headers=owner, json=body)
    preview = "/api/v1/auth/invitations/preview"
    assert world.client.post(preview, json={"token": old}).status_code == 410
    new = security.decrypt(last_event(world, "email.invitation")["token_encrypted"])
    assert world.client.post(preview, json={"token": new}).status_code == 200
    revoke = world.client.delete(f"{url}/{second.json()['id']}", headers=owner)
    assert revoke.status_code == 204
    assert world.client.post(preview, json={"token": new}).status_code == 410


def test_audit_log_shows_who_changed_what(world: World) -> None:
    arena = world.create_arena("Arena Auditoria")
    owner = world.headers(world.create_user((arena, "owner")))
    email = world.create_user((arena, "reception"))
    url = f"/api/v1/tenants/{arena.id}"
    world.client.patch(
        f"{url}/staff/{world.staff_id(arena, email)}",
        headers=owner,
        json={"role_id": str(arena.roles["finance"])},
    )
    page = world.client.get(f"{url}/audit-logs?limit=1", headers=owner).json()
    assert page["items"][0]["action"] == "staff.updated"
    assert page["items"][0]["changes"]["role_id"] == [
        str(arena.roles["reception"]),
        str(arena.roles["finance"]),
    ]
    older = world.client.get(f"{url}/audit-logs?cursor={page['next_cursor']}", headers=owner).json()
    assert [item["action"] for item in older["items"]] == ["tenant.created"]


def test_audit_log_names_people_and_items_of_the_arena_only(world: World) -> None:
    panel, other = world.panel(), world.panel()
    modality = panel.ok("POST", "/modalities", {"name": "Peteca"})
    court = panel.ok(
        "POST",
        "/courts",
        {"name": "Areia 1", "modality_ids": [modality["id"]], "base_price_cents": 9000},
    )
    panel.ok("POST", f"/courts/{court['id']}/archive")
    panel.ok("PUT", "/modules/staff", {"enabled": True})

    page = panel.get("/audit-logs")
    names = page["names"]
    # Item arquivado continua com nome, e a mudança cita o módulo pela chave.
    assert names[court["id"]] == "Areia 1"
    assert names[modality["id"]] == "Peteca"
    assert names["staff"] == "Funções personalizadas"
    actors = {item["actor_user_id"] for item in page["items"] if item["actor_kind"] == "staff"}
    assert len(actors) == 1 and actors <= names.keys()

    # A plataforma aparece sem quem fez, e nada de outra arena entra na lista.
    created = next(item for item in page["items"] if item["action"] == "tenant.created")
    assert created["actor_user_id"] is None
    assert not names.keys() & other.get("/audit-logs")["names"].keys()


def test_audit_log_does_not_resolve_a_foreign_id(world: World) -> None:
    panel, other = world.panel(), world.panel()
    foreign = other.ok("POST", "/modalities", {"name": "Segredo"})["id"]
    world.execute(
        "INSERT INTO audit_logs (tenant_id, actor_kind, action, entity_type, entity_id, changes)"
        " VALUES (:t, 'staff', 'modality.updated', 'modality', :e, '{}')",
        t=panel.arena.id,
        e=foreign,
    )
    page = panel.get("/audit-logs?limit=1")
    assert page["items"][0]["entity_id"] == foreign
    assert page["names"] == {}


# Funções próprias -------------------------------------------------------------------------


def test_custom_role(world: World) -> None:
    owner = world.panel()
    owner.ok("PUT", "/modules/staff", {"enabled": True})
    role = owner.ok(
        "POST", "/roles", {"name": "Zelador", "permissions": ["courts.manage", "schedule.read"]}
    )
    assert role["permissions"] == ["courts.manage", "schedule.read"]
    owner.arena.roles["zelador"] = role["id"]
    keeper = world.panel(owner.arena, "zelador")
    keeper.ok("POST", "/courts", {"name": "Quadra 1"})
    assert keeper.error("GET", "/settings")[1] == "permission_denied"

    url = f"/roles/{role['id']}"
    owner.ok("PATCH", url, {"version": 1, "permissions": ["schedule.read"]})
    # Vale no pedido seguinte, sem entrar de novo.
    assert keeper.error("POST", "/courts", {"name": "Quadra 2"})[1] == "permission_denied"
    assert owner.error("DELETE", url)[1] == "role_in_use"
    reception = {"role_id": str(owner.arena.roles["reception"])}
    owner.ok("PATCH", f"/staff/{world.staff_id(owner.arena, keeper.email)}", reception)
    owner.ok("DELETE", url)
    assert owner.error("POST", "/roles", {"name": "recepção", "permissions": ["x"]})[0] == 422


def test_roles_cannot_be_used_to_gain_access(world: World) -> None:
    owner = world.panel()
    owner.ok("PUT", "/modules/staff", {"enabled": True})
    admin = world.panel(owner.arena, "admin")
    roles = {item["key"]: item for item in admin.get("/roles")}
    billing = {"name": "Sócio", "permissions": ["billing.manage"]}
    assert admin.error("POST", "/roles", billing)[1] == "permission_denied"
    everything = {"version": 1, "permissions": sorted(ALL_PERMISSIONS)}
    reception = f"/roles/{roles['reception']['id']}"
    assert admin.error("PATCH", reception, everything)[1] == "permission_denied"
    own = {"version": 1, "permissions": ["staff.manage"]}
    assert admin.error("PATCH", f"/roles/{roles['admin']['id']}", own)[1] == "permission_denied"
    assert admin.error("PATCH", f"/roles/{roles['owner']['id']}", own)[1] == "role_locked"
    assert owner.error("DELETE", reception)[1] == "role_in_use"
    # Quem tem o acesso pode concedê-lo.
    owner.ok("POST", "/roles", billing)


def test_accepting_an_old_invitation_respects_the_current_limit(world: World) -> None:
    owner = world.panel()
    owner_invitation = security.decrypt(last_event(world, "email.invitation")["token_encrypted"])
    body = {"email": "tarde@example.com", "role_id": str(owner.arena.roles["reception"])}
    owner.ok("POST", "/staff/invitations", body)
    token = security.decrypt(last_event(world, "email.invitation")["token_encrypted"])
    limit = {"limit_key": "staff_users", "limit_value": 1, "reason": "Plano reduzido"}
    url = f"/api/platform/tenants/{owner.arena.id}/features"
    assert world.client.post(url, headers=world.admin_headers, json=limit).is_success
    accept = "/api/v1/auth/invitations/accept"
    person = {"name": "Pessoa Nova", "password": "saque-por-cima"}
    late = world.client.post(accept, json=person | {"token": token})
    assert (late.status_code, late.json()["code"]) == (403, "plan_limit_reached")
    # O proprietário sempre entra: é quem pode resolver o limite.
    invited = world.client.post(accept, json=person | {"token": owner_invitation})
    assert invited.status_code == 204


def test_invitation_with_more_access_is_out_of_reach(world: World) -> None:
    arena = world.create_arena("Arena Convites")
    owner = world.headers(world.create_user((arena, "owner")))
    admin = world.headers(world.create_user((arena, "admin")))
    url = f"/api/v1/tenants/{arena.id}/staff/invitations"
    body = {"email": "socia@example.com", "role_id": str(arena.roles["owner"])}
    invitation = world.client.post(url, headers=owner, json=body).json()["id"]

    lower = body | {"role_id": str(arena.roles["reception"])}
    assert world.client.post(url, headers=admin, json=lower).status_code == 403
    assert world.client.delete(f"{url}/{invitation}", headers=admin).status_code == 403
    assert world.client.delete(f"{url}/{invitation}", headers=owner).status_code == 204
