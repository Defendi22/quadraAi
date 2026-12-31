"""Clientes: cadastro, busca, conflito, bloqueio e anonimização."""

import json
from typing import Any
from uuid import uuid7

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from quadraai.core.db import transaction

from .world import Panel, World

JOANA = {"name": "Joana Lima", "phone": "(11) 98765-4321", "email": "Joana@Example.com"}


def create(panel: Panel, name: str, **extra: Any) -> dict[str, Any]:
    created: dict[str, Any] = panel.ok("POST", "/customers", {"name": name} | extra)
    return created


def found(panel: Panel, query: str) -> list[str]:
    return [item["name"] for item in panel.get(f"/customers?{query}")["items"]]


def audited(world: World, customer: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    with world.engine.begin() as db:
        rows = db.execute(
            text("SELECT action, changes FROM audit_logs WHERE entity_id = :id ORDER BY id"),
            {"id": customer["id"]},
        )
        return [(row.action, row.changes) for row in rows]


def test_reception_registers_and_edits_a_customer(world: World) -> None:
    arena = world.create_arena("Arena Teste")
    desk = world.panel(arena, "reception")
    version = world.config_version(arena)
    joana = create(desk, **JOANA, marketing_consent=True)
    assert (joana["phone"], joana["email"]) == ("+5511987654321", "joana@example.com")
    assert joana["marketing_consent_at"]

    path = f"/customers/{joana['id']}"
    body = {"version": 1, "name": "Joana Lima", "notes": "Prefere a quadra 2", "email": None}
    saved = desk.ok("PATCH", path, body | {"marketing_consent": True})
    assert (saved["notes"], saved["email"], saved["version"]) == ("Prefere a quadra 2", None, 2)
    # Aceitar de novo não muda a data em que a pessoa aceitou.
    assert saved["marketing_consent_at"] == joana["marketing_consent_at"]
    assert (
        desk.ok("PATCH", path, {"version": 2, "marketing_consent": False})["marketing_consent_at"]
        is None
    )
    assert desk.ok("PATCH", path, {"version": 3, "name": "Joana Lima"})["version"] == 3
    assert desk.error("PATCH", path, {"version": 1, "name": "Outra"})[:2] == (
        409,
        "version_conflict",
    )
    assert desk.get(path)["name"] == "Joana Lima"
    # Cliente não faz parte da página pública, então o cache dela continua valendo.
    assert world.config_version(arena) == version


def test_phone_belongs_to_one_customer_per_arena(world: World) -> None:
    alpha, beta = world.panel(), world.panel()
    create(alpha, **JOANA)
    other = create(alpha, "Rui")
    message = {"phone": "Já existe um cliente com este telefone."}
    twin = {"name": "Joana", "phone": "+55 11 98765 4321"}
    assert alpha.error("POST", "/customers", twin) == (409, "phone_taken", message)
    path = f"/customers/{other['id']}"
    assert alpha.error("PATCH", path, {"version": 1, "phone": JOANA["phone"]})[1] == "phone_taken"
    # A mesma pessoa em outra arena é outro cadastro, e uma não sabe da outra.
    assert create(beta, **JOANA)["name"] == "Joana Lima"
    # Sem telefone, vários podem existir.
    create(alpha, "Rui")


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"name": "J"}, "name"),
        ({"name": "Joana", "phone": "123"}, "phone"),
        ({"name": "Joana", "email": "joana"}, "email"),
        ({"name": "Joana", "notes": "x" * 1001}, "notes"),
        ({"name": "Joana", "tenant_id": str(uuid7())}, "tenant_id"),
    ],
)
def test_invalid_customer_points_to_the_field(
    body: dict[str, Any], field: str, world: World
) -> None:
    status, code, fields = world.panel(world.alpha).error("POST", "/customers", body)
    assert (status, code, list(fields)) == (422, "validation_error", [field])


def test_search_ignores_accents_and_order(world: World) -> None:
    panel = world.panel()
    create(panel, "Zélia Conceição", phone="1133334444")
    create(panel, "álvaro 100%", email="al_varo@example.com")
    create(panel, "Alvaro Braga", phone="(21) 99999-1234")
    create(panel, "Bruno Já Lima")
    assert found(panel, "") == ["álvaro 100%", "Alvaro Braga", "Bruno Já Lima", "Zélia Conceição"]
    for query, names in {
        "conceicao zelia": ["Zélia Conceição"],
        "ALVARO": ["álvaro 100%", "Alvaro Braga"],
        "(21) 99999": ["Alvaro Braga"],
        "%2B55 21": ["Alvaro Braga"],
        "3333-4444": ["Zélia Conceição"],
        # O que tem sentido especial na consulta é só texto.
        "%25": ["álvaro 100%"],
        "l_v": ["álvaro 100%"],
        "\\": [],
        "ninguem": [],
    }.items():
        assert found(panel, f"search={query.replace(' ', '%20')}") == names, query


def test_pages_follow_the_alphabet_without_gaps(world: World) -> None:
    panel = world.panel()
    names = ["Ana", "Ana", "Érica", "Eva", "Zoe"]
    for name in reversed(names):
        create(panel, name)
    seen, cursor = [], ""
    while cursor is not None:
        page = panel.get(f"/customers?limit=2{cursor and f'&cursor={cursor}'}")
        seen += page["items"]
        cursor = page["next_cursor"]
    assert [item["name"] for item in seen] == names
    assert len({item["id"] for item in seen}) == 5


def test_blocking_is_filtered_and_audited(world: World) -> None:
    panel = world.panel()
    rui = create(panel, "Rui")
    create(panel, "Ana")
    path = f"/customers/{rui['id']}"
    assert panel.ok("PATCH", path, {"version": 1, "is_blocked": True})["is_blocked"]
    assert found(panel, "blocked=true") == ["Rui"]
    assert found(panel, "blocked=false") == ["Ana"]
    panel.ok("PATCH", path, {"version": 2, "is_blocked": False, "notes": "Conversamos"})
    assert audited(world, rui) == [
        ("customer.created", {}),
        ("customer.blocked", {}),
        ("customer.unblocked", {}),
        ("customer.updated", {"fields": ["notes"]}),
    ]


def test_anonymizing_leaves_no_personal_data_anywhere(world: World) -> None:
    arena = world.create_arena("Arena Teste")
    panel = world.panel(arena)
    joana = create(panel, **JOANA, notes="Mora ao lado", marketing_consent=True)
    path = f"/customers/{joana['id']}"
    panel.ok("PATCH", path, {"version": 1, "name": "Joana Prado", "is_blocked": True})
    assert panel.error("POST", f"{path}/anonymize", {"version": 1})[1] == "version_conflict"
    panel.ok("POST", f"{path}/anonymize", {"version": 2})

    gone = panel.get(path)
    assert gone["name"] == "Cliente anonimizado"
    assert gone["anonymized_at"]
    assert not any(
        gone[key] for key in ("phone", "email", "notes", "marketing_consent_at", "is_blocked")
    )
    assert found(panel, "") == []
    with world.engine.begin() as db:
        for table in ("customers", "audit_logs", "outbox_events"):
            rows = db.scalars(
                text(f"SELECT x::text FROM {table} x WHERE tenant_id = :t"), {"t": arena.id}
            )
            content = json.dumps(list(rows), ensure_ascii=False).lower()
            assert not any(part in content for part in ("joana", "98765", "ao lado")), table

    for method, target, body in (
        ("PATCH", path, {"version": 3, "name": "Joana"}),
        ("POST", f"{path}/anonymize", {"version": 3}),
    ):
        assert panel.error(method, target, body)[:2] == (409, "customer_anonymized")
    # O telefone fica livre para um cadastro novo.
    create(panel, **JOANA)


def test_history_names_customers_only_to_who_can_see_them(world: World) -> None:
    arena = world.create_arena("Arena Teste")
    owner = world.panel(arena)
    joana, rui = create(owner, "Joana"), create(owner, "Rui")
    owner.ok("POST", f"/customers/{rui['id']}/anonymize", {"version": 1})
    names = owner.get("/audit-logs")["names"]
    assert names[joana["id"]] == "Joana"
    assert rui["id"] not in names

    world.execute(
        "DELETE FROM role_permissions WHERE role_id = :r AND permission_key = 'customers.read'",
        r=arena.roles["admin"],
    )
    names = world.panel(arena, "admin").get("/audit-logs")["names"]
    assert joana["id"] not in names


def test_database_refuses_deletion_and_half_anonymization(world: World) -> None:
    ana = create(world.panel(world.alpha), "Ana", notes="Observação")
    with (
        pytest.raises(ProgrammingError, match="permission denied"),
        transaction("api", tenant_id=world.alpha.id) as db,
    ):
        db.execute(text("DELETE FROM customers"))
    with (
        pytest.raises(IntegrityError, match="check constraint"),
        transaction("api", tenant_id=world.alpha.id) as db,
    ):
        db.execute(
            text("UPDATE customers SET anonymized_at = now() WHERE id = :id"), {"id": ana["id"]}
        )
    # O console não enxerga cliente nenhum.
    with (
        pytest.raises(ProgrammingError, match="permission denied"),
        transaction("platform", tenant_id=world.alpha.id) as db,
    ):
        db.execute(text("SELECT 1 FROM customers"))
