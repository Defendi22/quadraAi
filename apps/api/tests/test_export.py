"""Exportação dos dados de uma pessoa (PLAN.md, seção 16.4)."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from .test_customers import audited
from .test_reservations import Venue, create_venue
from .world import World


@pytest.fixture
def venue(world: World) -> Venue:
    return create_venue(world)


def export(venue: Venue, query: str = "") -> Any:
    return venue.panel.get(f"/customers/{venue.customer}/export{query}")


def test_export_brings_only_what_belongs_to_the_person(venue: Venue) -> None:
    panel = venue.panel
    other = panel.ok("POST", "/customers", {"name": "Rui Alves", "phone": "11911112222"})["id"]
    venue.book("09:00", customer_id=other)
    first, last = venue.book("10:00"), venue.book("12:00")
    panel.ok("PUT", "/modules/recurring", {"enabled": True})
    day = datetime.now(UTC).date() + timedelta(days=5)
    weekly = {
        "court_id": venue.court, "modality_id": venue.modality, "starts_on": str(day),
        "start_minute": 1140, "duration_minutes": 60, "ends_on": str(day),
    }  # fmt: skip
    panel.ok("POST", "/recurring", weekly | {"customer_id": venue.customer})
    panel.ok("POST", "/recurring", weekly | {"customer_id": other, "start_minute": 1260})

    found = export(venue)
    assert (found["customer"]["name"], found["customer"]["phone"]) == (
        "Lia Prado",
        "+5511987654321",
    )
    assert found["timezone"] == "America/Sao_Paulo"
    codes = [item["code"] for item in found["reservations"]]
    assert codes[:2] == [last["code"], first["code"]]
    assert [item["source"] for item in found["reservations"]] == ["staff", "staff", "recurring"]
    game = found["reservations"][0]
    assert (game["court_name"], game["modality_name"]) == ("Areia 1", "Futevôlei")
    assert (game["status"], game["total_cents"]) == ("confirmed", 10000)
    assert [(item["start_minute"], item["ends_on"]) for item in found["recurring"]] == [
        (1140, str(day))
    ]
    assert "Rui" not in str(found)
    assert not found["staff_only_omitted"]


def test_staff_notes_leave_only_when_asked(venue: Venue, world: World) -> None:
    panel, url = venue.panel, f"/customers/{venue.customer}"
    row = venue.book(internal_notes="Paga atrasado")
    panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Brigou na quadra"})
    version = panel.get(url)["version"]
    panel.ok("PATCH", url, {"version": version, "notes": "Difícil", "is_blocked": True})

    found = export(venue)
    assert found["staff_only_omitted"]
    assert (found["customer"]["notes"], found["customer"]["is_blocked"]) == (None, None)
    assert not any(part in str(found) for part in ("Paga atrasado", "Brigou", "Difícil"))

    found = export(venue, "?staff_only=true")
    assert not found["staff_only_omitted"]
    assert (found["customer"]["notes"], found["customer"]["is_blocked"]) == ("Difícil", True)
    assert found["reservations"][0]["staff_notes"] == ["Paga atrasado", "Brigou na quadra"]
    # Fica registrado quem levou e se levou as anotações, nunca o que elas dizem.
    assert audited(world, {"id": venue.customer})[-2:] == [
        ("customer.exported", {}),
        ("customer.exported", {"fields": ["staff_only"]}),
    ]


def test_export_needs_its_own_permission(venue: Venue) -> None:
    url = f"/customers/{venue.customer}/export"
    assert venue.as_role("reception").panel.error("GET", url)[:2] == (403, "permission_denied")
    assert venue.as_role("admin").panel.get(url)["customer"]["name"] == "Lia Prado"


def test_suspended_arena_still_answers_who_asks(venue: Venue, world: World) -> None:
    world.execute("UPDATE tenants SET status = 'suspended' WHERE id = :t", t=venue.panel.arena.id)
    assert export(venue)["customer"]["name"] == "Lia Prado"


def test_erased_customer_has_nothing_to_export(venue: Venue, world: World) -> None:
    url = f"/customers/{venue.customer}"
    version = venue.panel.get(url)["version"]
    venue.panel.ok("POST", f"{url}/anonymize", {"version": version})
    assert venue.panel.error("GET", f"{url}/export")[:2] == (409, "customer_anonymized")
    actions = [action for action, _ in audited(world, {"id": venue.customer})]
    assert actions == ["customer.created", "customer.anonymized"]
