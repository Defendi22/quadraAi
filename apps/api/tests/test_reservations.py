"""Reservas e bloqueios pela API, com as disputas por horário em um PostgreSQL real."""

from collections import Counter
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid7

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from quadraai.core.db import transaction
from quadraai.core.errors import ApiError
from quadraai.core.scope import Scope
from quadraai.modules.customers import service as customers
from quadraai.modules.reservations import routines, service
from quadraai.modules.reservations.schemas import CreateReservationInput

from .world import Panel, World

DAY = datetime.now(UTC).date() + timedelta(days=20)
NEXT = DAY + timedelta(days=1)


def at(clock: str, day: date = DAY, offset: str = "-03:00") -> str:
    return f"{day}T{clock}:00{offset}"


@dataclass(frozen=True)
class Venue:
    """Uma arena aberta das 8h às 23h, com uma quadra e um cliente."""

    panel: Panel
    court: str
    modality: str
    customer: str

    def slot(self, clock: str = "10:00", **changes: Any) -> dict[str, Any]:
        return {
            "court_id": self.court, "starts_at": at(clock), "duration_minutes": 60,
        } | changes  # fmt: skip

    def booking(self, clock: str = "10:00", **changes: Any) -> dict[str, Any]:
        people = {"modality_id": self.modality, "customer_id": self.customer}
        return self.slot(clock) | people | changes

    def book(self, clock: str = "10:00", **changes: Any) -> Any:
        return self.panel.ok("POST", "/reservations", self.booking(clock, **changes))

    def refuse(self, clock: str = "10:00", **changes: Any) -> tuple[int, str, dict[str, str]]:
        return self.panel.error("POST", "/reservations", self.booking(clock, **changes))

    def block(self, start: str, end: str, **changes: Any) -> dict[str, Any]:
        period = {"starts_at": at(start), "ends_at": at(end), "reason": "Manutenção"}
        return {"court_ids": [self.court]} | period | changes

    def rules(self, **changes: Any) -> None:
        found = self.panel.get("/booking-rules")
        body = found["default"] | {"version": found["version"]} | changes
        self.panel.ok("PUT", "/booking-rules", body)

    def ask(self, clock: str = "10:00", **changes: Any) -> str:
        """Pedido de um cliente, sem passar pela página. Ela é testada em test_public_booking."""
        data = CreateReservationInput.model_validate(self.booking(clock, **changes))
        with transaction("api", tenant_id=self.panel.arena.id) as db:
            scope = Scope(db, self.panel.arena.id, None)
            assert data.customer_id
            customer = customers.get_customer(scope, data.customer_id)
            row = service.place(
                scope, uuid7(), data, data.modality_id, lambda _: customer, source="online",
                quoted_total_cents=data.quoted_total_cents,
            )  # fmt: skip
            return str(row.id)

    def as_role(self, role: str) -> Venue:
        return replace(self, panel=self.panel.world.panel(self.panel.arena, role))

    def shift(self, reservation_id: str, hours: int) -> None:
        """Leva a reserva para perto de agora, como se o tempo tivesse passado."""
        world = self.panel.world
        new = datetime.now(UTC).replace(microsecond=0) + timedelta(hours=hours)
        world.execute(
            "UPDATE reservations SET starts_at = :s, ends_at = :e WHERE id = :id",
            s=new, e=new + timedelta(hours=1), id=reservation_id,
        )  # fmt: skip
        world.execute(
            "UPDATE court_allocations SET period = tstzrange(:s, :e) WHERE reservation_id = :id",
            s=new, e=new + timedelta(hours=1), id=reservation_id,
        )  # fmt: skip

    def overdue(self, reservation_id: str) -> None:
        self.panel.world.execute(
            "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id",
            id=reservation_id,
        )

    def held(self) -> int:
        found: int = self.panel.world.scalar(
            "SELECT count(*) FROM court_allocations WHERE tenant_id = :t", t=self.panel.arena.id
        )
        return found


def create_venue(world: World) -> Venue:
    panel = world.panel()
    week = [{"weekday": d, "open_minute": 480, "close_minute": 1380} for d in range(7)]
    panel.ok("PUT", "/operating-hours", {"version": 1, "ranges": week})
    modality = panel.ok("POST", "/modalities", {"name": "Futevôlei"})["id"]
    court = {"name": "Areia 1", "modality_ids": [modality], "base_price_cents": 10000}
    person = {"name": "Lia Prado", "phone": "11987654321"}
    return Venue(
        panel, panel.ok("POST", "/courts", court)["id"], modality,
        panel.ok("POST", "/customers", person)["id"],
    )  # fmt: skip


@pytest.fixture
def venue(world: World) -> Venue:
    return create_venue(world)


def second_court(venue: Venue, **changes: Any) -> str:
    body = {"name": "Areia 2", "modality_ids": [venue.modality], "base_price_cents": 10000}
    return str(venue.panel.ok("POST", "/courts", body | changes)["id"])


def race(calls: list[Callable[[], Any]]) -> list[Any]:
    with ThreadPoolExecutor(len(calls)) as pool:
        return [item.result() for item in [pool.submit(call) for call in calls]]


# Conflito ---------------------------------------------------------------------------------


def test_fifty_people_want_the_same_slot(venue: Venue) -> None:
    """CA-16: uma reserva criada e quarenta e nove respostas claras."""
    body = venue.booking("19:00")
    venue.panel.get("/context")
    found = race([lambda: venue.panel.call("POST", "/reservations", body)] * 50)
    assert Counter(r.status_code for r in found) == {201: 1, 409: 49}
    codes = {r.json()["code"] for r in found if r.status_code == 409}
    assert codes == {"slot_unavailable"}
    assert venue.held() == 1


def test_block_and_reservation_race(venue: Venue) -> None:
    """CA-17: reserva e bloqueio simultâneos nunca ficam os dois."""
    for hour in range(9, 15):
        found = race([
            lambda hour=hour: venue.panel.call(
                "POST", "/reservations", venue.booking(f"{hour:02}:00")
            ),
            lambda hour=hour: venue.panel.call(
                "POST", "/blocked-periods", venue.block(f"{hour:02}:30", f"{hour:02}:45")
            ),
        ])  # fmt: skip
        assert sorted(r.status_code for r in found) == [201, 409]
    assert venue.held() == 6


def test_block_refuses_a_taken_court_and_the_other_way_round(venue: Venue) -> None:
    panel, other = venue.panel, second_court(venue)
    venue.book("10:00")
    both = venue.block("10:30", "12:00", court_ids=None)
    response = panel.call("POST", "/blocked-periods", both)
    assert response.status_code == 409
    assert response.json()["detail"].endswith("em: Areia 1.")
    # Tudo ou nada: a outra quadra também não foi bloqueada.
    assert venue.held() == 1

    blocks = panel.ok("POST", "/blocked-periods", venue.block("11:00", "12:00", court_ids=None))
    assert {b["court_id"] for b in blocks} == {venue.court, other}
    assert venue.refuse("11:00")[:2] == (409, "slot_unavailable")
    mine = next(b["id"] for b in blocks if b["court_id"] == venue.court)
    panel.ok("DELETE", f"/blocked-periods/{mine}")
    assert panel.error("DELETE", f"/blocked-periods/{mine}")[0] == 404
    venue.book("11:00")

    trail = panel.get("/audit-logs?limit=10")["items"]
    actions = Counter(item["action"] for item in trail)
    assert actions["blocked_period.created"] == 2
    assert actions["blocked_period.removed"] == 1


def test_crossed_reschedules_never_overlap(venue: Venue) -> None:
    """Duas pessoas trocam os horários entre si ao mesmo tempo."""
    first, second = venue.book("10:00"), venue.book("12:00")

    def move(row: Any, clock: str) -> Any:
        body = venue.slot(clock, version=row["version"])
        return venue.panel.call("POST", f"/reservations/{row['id']}/reschedule", body)

    found = race([lambda: move(first, "12:00"), lambda: move(second, "10:00")])
    assert [r.status_code for r in found] == [409, 409]
    assert venue.held() == 2
    # Os dois querem o mesmo horário livre: só um leva.
    found = race([lambda: move(first, "15:00"), lambda: move(second, "15:00")])
    assert sorted(r.status_code for r in found) == [200, 409]
    assert venue.held() == 2


def test_database_refuses_the_overlap_by_itself(venue: Venue) -> None:
    """Mesmo um código com defeito não consegue gravar o conflito."""
    row = venue.book("10:00")
    other = venue.book("12:00")
    with pytest.raises(IntegrityError, match="court_allocations_no_overlap"):
        venue.panel.world.execute(
            "UPDATE court_allocations SET period ="
            " (SELECT period FROM court_allocations WHERE reservation_id = :a)"
            " WHERE reservation_id = :b",
            a=row["id"], b=other["id"],
        )  # fmt: skip


def test_neighbours_and_preparation_time(venue: Venue) -> None:
    venue.book("10:00")
    venue.book("11:00")
    assert venue.refuse("10:30")[1] == "slot_unavailable"
    venue.rules(buffer_minutes=15)
    # O preparo vale para reservas novas: a das 9h entraria no horário da das 10h.
    assert venue.refuse("09:00")[1] == "slot_unavailable"
    venue.book("12:00")
    assert venue.refuse("13:00")[1] == "slot_unavailable"
    venue.book("13:15")


# Repetição --------------------------------------------------------------------------------


def test_same_key_creates_once(venue: Venue) -> None:
    world, panel = venue.panel.world, venue.panel
    url = f"/api/v1/tenants/{panel.arena.id}/reservations"
    headers = world.headers(panel.email) | {"Idempotency-Key": "toque-duplo"}

    def send(body: dict[str, Any], sent: dict[str, str] = headers) -> Any:
        return world.client.post(url, headers=sent, json=body)

    # Com pessoa nova, uma repetição também duplicaria o cadastro.
    body = venue.booking(customer_id=None, new_customer={"name": "Téo Luz"})
    found = race([lambda: send(body)] * 8)
    assert {r.status_code for r in found} == {201}
    assert len({r.json()["id"] for r in found}) == 1
    assert len(panel.get("/customers?search=Téo")["items"]) == 1

    changed = send(venue.booking("15:00"))
    assert (changed.status_code, changed.json()["code"]) == (409, "idempotency_key_reused")
    assert send(body, world.headers(panel.email)).status_code == 422


def test_failed_attempt_frees_the_key(venue: Venue) -> None:
    world, panel = venue.panel.world, venue.panel
    headers = world.headers(panel.email) | {"Idempotency-Key": "tentar-de-novo"}
    url = f"/api/v1/tenants/{panel.arena.id}/reservations"
    block = panel.ok("POST", "/blocked-periods", venue.block("10:00", "11:00"))[0]
    assert world.client.post(url, headers=headers, json=venue.booking()).status_code == 409
    panel.ok("DELETE", f"/blocked-periods/{block['id']}")
    assert world.client.post(url, headers=headers, json=venue.booking()).status_code == 201


# Regras, preço e permissões ---------------------------------------------------------------


def test_staff_booking_is_confirmed_with_price_and_history(venue: Venue) -> None:
    """O exemplo da seção 10.3: 17:30 às 19:00 passa de uma faixa para outra."""
    night = {"name": "Noite", "weekdays": list(range(7)), "price_cents": 14000}
    venue.panel.ok("POST", "/pricing-rules", night | {"start_minute": 1080, "end_minute": 1380})
    found = venue.book("17:30", duration_minutes=90, internal_notes="Traz a bola")
    assert (found["status"], found["source"], found["total_cents"]) == ("confirmed", "staff", 19000)
    lines = [(x["name"], x["minutes"], x["price_cents"]) for x in found["price_lines"]]
    assert lines == [("Preço base", 30, 10000), ("Noite", 60, 14000)]
    assert len(found["code"]) == 6
    assert found["customer"]["phone"].endswith("987654321")
    assert found["actions"] == ["reschedule", "cancel"]
    assert [(h["from_status"], h["to_status"], h["actor_name"]) for h in found["history"]] == [
        (None, "confirmed", "Pessoa Teste")
    ]
    # Mudar o preço depois não altera a reserva.
    court = venue.panel.get(f"/courts/{venue.court}")
    change = {"version": court["version"], "base_price_cents": 99900}
    venue.panel.ok("PATCH", f"/courts/{venue.court}", change)
    assert venue.panel.get(f"/reservations/{found['id']}")["total_cents"] == 19000


def test_price_changed_since_the_quote(venue: Venue) -> None:
    ask = venue.slot() | {"modality_id": venue.modality}
    quote = venue.panel.ok("POST", "/reservations/quote", ask)
    assert (quote["total_cents"], quote["problem"], quote["can_override"]) == (10000, None, False)
    assert venue.refuse(quoted_total_cents=9000)[:2] == (409, "price_changed")
    row = venue.book(quoted_total_cents=quote["total_cents"])
    taken = venue.panel.ok("POST", "/reservations/quote", ask)
    assert taken["problem"] and not taken["can_override"]
    own = venue.panel.ok("POST", "/reservations/quote", ask | {"reservation_id": row["id"]})
    assert own["problem"] is None


def test_override_needs_permission(venue: Venue) -> None:
    status, code, fields = venue.refuse("23:30")
    assert (status, code, list(fields)) == (422, "booking_rule_violation", ["starts_at"])
    assert list(venue.refuse(duration_minutes=50)[2]) == ["duration_minutes"]
    ask = venue.slot("23:30") | {"modality_id": venue.modality}
    assert venue.panel.ok("POST", "/reservations/quote", ask)["can_override"]

    reception = venue.as_role("reception")
    assert reception.refuse("23:30", override_rules=True)[:2] == (403, "permission_denied")
    # Atravessa a meia-noite, fora do horário, porque o dono quis.
    late = venue.book("23:30", override_rules=True)
    assert late["ends_at"].startswith(f"{NEXT}T03:30")
    # Nem a exceção passa por cima de um conflito.
    assert venue.refuse("23:30", override_rules=True)[1] == "slot_unavailable"


def test_refusals_before_the_database(venue: Venue) -> None:
    past = datetime.now(UTC) - timedelta(hours=3)
    assert list(venue.refuse(starts_at=past.isoformat())[2]) == ["starts_at"]
    far = datetime.now(UTC) + timedelta(days=800)
    assert list(venue.refuse(starts_at=far.isoformat())[2]) == ["starts_at"]
    assert venue.refuse(starts_at=f"{DAY}T10:00:00")[0] == 422
    assert venue.refuse(customer_id=None)[0] == 422
    other = venue.panel.ok("POST", "/modalities", {"name": "Tênis"})["id"]
    assert list(venue.refuse(modality_id=other)[2]) == ["modality_id"]
    second = second_court(venue)
    venue.panel.ok("PATCH", f"/courts/{second}", {"version": 1, "status": "inactive"})
    assert list(venue.refuse(court_id=second)[2]) == ["court_id"]
    assert venue.held() == 0


def test_special_date_closes_the_court(venue: Venue) -> None:
    closed = {"date": str(DAY), "is_closed": True}
    venue.panel.ok("POST", "/special-dates", closed)
    assert venue.refuse()[1] == "booking_rule_violation"
    venue.book(starts_at=at("10:00", NEXT))


def test_arena_clock_decides(venue: Venue) -> None:
    """9h em São Paulo são 8h em Manaus, onde a mesma arena abriria só então."""
    settings = {"version": 1, "name": "Arena Teste", "timezone": "America/Manaus"}
    venue.panel.ok("PUT", "/settings", settings)
    assert venue.refuse("08:30")[1] == "booking_rule_violation"
    venue.book("09:00")
    url = f"/availability?date={DAY}&modality_id={venue.modality}"
    found = venue.panel.get(url)
    assert found["timezone"] == "America/Manaus"
    # 8h já foi. A primeira livre é 9h de Manaus.
    assert found["slots"][0]["starts_at"].startswith(f"{DAY}T13:00")


def test_who_sees_and_who_does(venue: Venue) -> None:
    row = venue.book()
    finance = venue.as_role("finance").panel
    assert finance.error("POST", "/reservations", venue.booking("12:00"))[0] == 403
    role = {"name": "Portaria", "permissions": ["schedule.read", "reservations.read",
                                                 "reservations.write"]}  # fmt: skip
    venue.panel.ok("PUT", "/modules/staff", {"enabled": True})
    made = venue.panel.ok("POST", "/roles", role)["id"]
    arena = venue.panel.arena
    door = replace(arena, roles=arena.roles | {"door": UUID(made)})
    panel = Panel(venue.panel.world, door, venue.panel.world.create_user((door, "door")))
    assert panel.get(f"/reservations/{row['id']}")["customer"]["phone"] is None
    assert panel.get(f"/schedule?from={DAY}&to={DAY}")["reservations"][0]["customer"] == {
        "id": venue.customer, "name": "Lia Prado", "phone": None,
    }  # fmt: skip
    new = venue.booking("12:00", customer_id=None, new_customer={"name": "Nova"})
    assert panel.error("POST", "/reservations", new)[0] == 403
    panel.ok("POST", "/reservations", venue.booking("12:00"))


# Situações --------------------------------------------------------------------------------


def test_request_is_approved_or_rejected(venue: Venue) -> None:
    venue.rules(requires_approval=True, approval_timeout_minutes=60)
    one, two = venue.ask("10:00"), venue.ask("11:00")
    pending = venue.panel.get("/reservations?status=pending_approval&soonest=true")["items"]
    assert [item["id"] for item in pending] == [one, two]
    assert pending[0]["expires_at"]
    # O pedido já segura o horário.
    assert venue.refuse("10:00")[1] == "slot_unavailable"

    found = venue.panel.ok("POST", f"/reservations/{one}/approve")
    assert (found["status"], found["expires_at"]) == ("confirmed", None)
    assert venue.panel.error("POST", f"/reservations/{one}/approve")[1] == "invalid_transition"
    body = {"reason": "Quadra em obra"}
    assert venue.panel.ok("POST", f"/reservations/{two}/reject", body)["actions"] == []
    venue.book("11:00")


def test_two_people_answer_the_same_request(venue: Venue) -> None:
    venue.rules(requires_approval=True)
    row = venue.ask()
    url = f"/reservations/{row}"
    found = race([
        lambda: venue.panel.call("POST", f"{url}/approve"),
        lambda: venue.panel.call("POST", f"{url}/reject", {}),
    ])  # fmt: skip
    assert sorted(r.status_code for r in found) == [200, 409]
    assert len(venue.panel.get(url)["history"]) == 2


def test_overdue_request_frees_the_slot_without_the_worker(venue: Venue) -> None:
    venue.rules(requires_approval=True)
    row = venue.ask()
    venue.overdue(row)
    assert venue.panel.error("POST", f"/reservations/{row}/approve")[1] == "request_expired"
    url = f"/availability?date={DAY}&modality_id={venue.modality}"
    assert at("10:00") in {_local(slot["starts_at"]) for slot in venue.panel.get(url)["slots"]}
    venue.book("10:00")
    last = venue.panel.get(f"/reservations/{row}")["history"][-1]
    assert (last["to_status"], last["actor_kind"]) == ("expired", "system")


def _local(moment: str) -> str:
    there = datetime.fromisoformat(moment) - timedelta(hours=3)
    return there.strftime("%Y-%m-%dT%H:%M:%S-03:00")


def test_online_rules(venue: Venue) -> None:
    """Quem reserva pelo site segue a grade e a antecedência. A equipe, não."""
    with pytest.raises(ApiError) as refused:
        venue.ask("10:20")
    assert refused.value.code == "booking_rule_violation"
    venue.rules(max_advance_days=5)
    with pytest.raises(ApiError):
        venue.ask("10:00")
    venue.book("10:20")
    venue.rules(max_advance_days=60)
    row = venue.panel.get(f"/reservations/{venue.ask('12:00')}")
    assert (row["status"], row["source"]) == ("confirmed", "online")


def test_cancel_frees_the_slot(venue: Venue) -> None:
    row = venue.book()
    url = f"/reservations/{row['id']}"
    assert venue.panel.error("POST", f"{url}/cancel", {})[0] == 422
    found = venue.panel.ok("POST", f"{url}/cancel", {"reason": "Chuva"})
    assert (found["status"], found["cancel_reason"]) == ("cancelled", "Chuva")
    assert found["history"][-1]["reason"] == "Chuva"
    assert venue.held() == 0
    assert venue.panel.get(f"/schedule?from={DAY}&to={DAY}")["reservations"] == []
    venue.book()


def test_reschedule_keeps_the_reservation(venue: Venue) -> None:
    other = second_court(venue, base_price_cents=15000)
    row = venue.book("10:00")
    url = f"/reservations/{row['id']}"
    to_other = venue.slot("10:30", court_id=other, version=1)
    wrong = to_other | {"quoted_total_cents": 10000}
    assert venue.panel.error("POST", f"{url}/reschedule", wrong)[1] == "price_changed"
    found = venue.panel.ok("POST", f"{url}/reschedule", to_other)
    assert (found["code"], found["court_name"]) == (row["code"], "Areia 2")
    assert (found["total_cents"], found["version"]) == (15000, 2)
    moved = found["history"][-1]
    assert moved["previous_court_name"] == "Areia 1"
    assert _local(moved["previous_starts_at"]) == at("10:00")
    assert venue.panel.error("POST", f"{url}/reschedule", to_other)[1] == "version_conflict"
    # Encostar no próprio horário não é conflito.
    venue.panel.ok("POST", f"{url}/reschedule", to_other | {"starts_at": at("11:00"), "version": 2})
    venue.book("10:00")
    assert venue.held() == 2


def test_no_show_and_correction(venue: Venue) -> None:
    row = venue.book()
    url = f"/reservations/{row['id']}"
    assert venue.panel.error("POST", f"{url}/no-show")[1] == "invalid_transition"
    venue.shift(row["id"], hours=-3)
    assert venue.panel.get(url)["actions"] == ["attended", "no_show", "cancel"]
    assert venue.panel.ok("POST", f"{url}/no-show")["status"] == "no_show"
    assert venue.panel.ok("POST", f"{url}/attended")["status"] == "completed"
    assert venue.panel.ok("POST", f"{url}/no-show")["actions"] == ["attended"]


def test_notes_have_a_version(venue: Venue) -> None:
    url = f"/reservations/{venue.book()['id']}"
    venue.panel.ok("PATCH", url, {"version": 1, "internal_notes": "Pagou na hora"})
    stale = {"version": 1, "internal_notes": "Outra"}
    assert venue.panel.error("PATCH", url, stale)[1] == "version_conflict"
    assert venue.panel.get(url)["internal_notes"] == "Pagou na hora"


# Consulta ---------------------------------------------------------------------------------


def test_schedule_and_availability_agree(venue: Venue) -> None:
    other = second_court(venue, base_price_cents=15000)
    venue.book("10:00")
    venue.panel.ok("POST", "/blocked-periods", venue.block("14:00", "16:00"))
    found = venue.panel.get(f"/schedule?from={DAY}&to={NEXT}")
    assert [c["name"] for c in found["courts"]] == ["Areia 1", "Areia 2"]
    assert (len(found["reservations"]), len(found["blocks"]), len(found["open"])) == (1, 1, 4)
    alone = venue.panel.get(f"/schedule?from={DAY}&to={DAY}&court_id={other}")
    assert (alone["reservations"], alone["blocks"], len(alone["open"])) == ([], [], 1)

    url = f"/availability?date={DAY}&modality_id={venue.modality}"
    slots = venue.panel.get(url)["slots"]
    mine = {_local(s["starts_at"])[11:16] for s in slots if s["court_id"] == venue.court}
    hours = {f"{hour:02}:00" for hour in range(8, 23)}
    assert mine == hours - {"10:00", "14:00", "15:00"}
    assert {s["total_cents"] for s in slots if s["court_id"] == other} == {15000}
    longer = venue.panel.get(f"{url}&duration=120&court_id={venue.court}")["slots"]
    assert "09:00" not in {_local(s["starts_at"])[11:16] for s in longer}

    assert venue.panel.error("GET", f"/schedule?from={NEXT}&to={DAY}")[0] == 422
    assert venue.panel.error("GET", f"/schedule?from={DAY}&to={DAY + timedelta(14)}")[0] == 422


def test_schedule_shows_the_longest_game_of_the_day_before(venue: Venue) -> None:
    """A busca olha só 24 horas para trás, que é a duração máxima de um jogo."""
    venue.book("00:05", duration_minutes=1440, override_rules=True)
    for day in (DAY, NEXT):
        assert len(venue.panel.get(f"/schedule?from={day}&to={day}")["reservations"]) == 1
    after = NEXT + timedelta(days=1)
    assert venue.panel.get(f"/schedule?from={after}&to={after}")["reservations"] == []


def test_list_filters_and_pages(venue: Venue) -> None:
    made = [venue.book(f"{hour}:00") for hour in (10, 12, 14)]
    ids = [row["id"] for row in made]
    assert [r["id"] for r in venue.panel.get("/reservations")["items"]] == ids[::-1]
    first = venue.panel.get("/reservations?soonest=true&limit=2")
    assert [r["id"] for r in first["items"]] == ids[:2]
    rest = venue.panel.get(f"/reservations?soonest=true&limit=2&cursor={first['next_cursor']}")
    assert [r["id"] for r in rest["items"]] == ids[2:]
    assert rest["next_cursor"] is None

    def count(query: str) -> int:
        return len(venue.panel.get(f"/reservations?{query}")["items"])

    assert count(f"search={made[0]['code'].lower()}") == 1
    assert count("search=prado") == 3
    assert count("search=ninguem") == 0
    assert count(f"customer_id={venue.customer}&status=confirmed&status=cancelled") == 3
    assert count(f"from={DAY}&to={DAY}") == 3
    assert count(f"from={NEXT}") == 0


# Efeitos em outros módulos ----------------------------------------------------------------


def test_court_with_bookings_is_not_archived(venue: Venue) -> None:
    row = venue.book()
    assert venue.panel.error("POST", f"/courts/{venue.court}/archive")[:2] == (
        409, "court_has_reservations",
    )  # fmt: skip
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Obra"})
    venue.panel.ok("POST", f"/courts/{venue.court}/archive")
    assert venue.panel.get(f"/reservations/{row['id']}")["court_name"] == "Areia 1"


def test_anonymized_customer_leaves_no_text(venue: Venue) -> None:
    row = venue.book(internal_notes="Telefone da mãe: 1199")
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Lia adoeceu"})
    other = venue.panel.ok("POST", "/customers", {"name": "Rui"})["id"]
    kept = venue.book("15:00", customer_id=other)
    venue.panel.ok("POST", f"/reservations/{kept['id']}/cancel", {"reason": "Choveu"})
    url = f"/customers/{venue.customer}"
    version = venue.panel.get(url)["version"]

    def reasons(reservation_id: str) -> list[str | None]:
        found = venue.panel.get(f"/reservations/{reservation_id}")
        return [found["cancel_reason"], found["history"][-1]["reason"]]

    # Sem a anonimização, a função do banco não apaga nada.
    with transaction("api", tenant_id=venue.panel.arena.id) as db:
        db.execute(text("SELECT forget_customer_reasons(:c)"), {"c": venue.customer})
    assert reasons(row["id"]) == ["Lia adoeceu", "Lia adoeceu"]
    venue.panel.ok("POST", f"{url}/anonymize", {"version": version})
    found = venue.panel.get(f"/reservations/{row['id']}")
    assert found["internal_notes"] is None
    assert reasons(row["id"]) == [None, None]
    assert reasons(kept["id"]) == ["Choveu", "Choveu"]
    assert found["customer"]["name"] != "Lia Prado"
    assert list(venue.refuse("12:00")[2]) == ["customer_id"]


def test_history_cannot_be_rewritten(venue: Venue) -> None:
    venue.book()
    for statement in (
        "UPDATE reservation_status_history SET reason = 'x'",
        "DELETE FROM reservation_status_history",
        "DELETE FROM reservations",
    ):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            transaction("api", tenant_id=venue.panel.arena.id) as db,
        ):
            db.execute(text(statement))


def test_occupancy_of_each_day(venue: Venue) -> None:
    def days() -> list[tuple[str, int, int | None]]:
        found = venue.panel.get(f"/occupancy?from={DAY}&to={NEXT}")
        return [(item["date"], item["reservations"], item["percent"]) for item in found]

    # Aberta por 15 horas.
    assert days() == [(str(DAY), 0, 0), (str(NEXT), 0, 0)]
    venue.book("10:00", duration_minutes=90)
    gone = venue.book("15:00")
    venue.panel.ok("POST", f"/reservations/{gone['id']}/cancel", {"reason": "Chuva"})
    venue.rules(requires_approval=True)
    venue.ask("20:00", duration_minutes=90)
    assert days() == [(str(DAY), 2, 20), (str(NEXT), 0, 0)]
    # Sem cinco horas à venda, o mesmo jogo pesa mais.
    venue.panel.ok("POST", "/blocked-periods", venue.block("13:00", "18:00"))
    assert days()[0] == (str(DAY), 2, 30)
    # Quadra em manutenção não está à venda.
    other = second_court(venue)
    assert days()[0][2] == 12
    venue.panel.ok("PATCH", f"/courts/{other}", {"version": 1, "status": "maintenance"})
    assert days()[0][2] == 30
    far = DAY + timedelta(days=14)
    assert venue.panel.error("GET", f"/occupancy?from={DAY}&to={far}")[0] == 422


# Worker -----------------------------------------------------------------------------------


def test_worker_settles_what_the_clock_decides(venue: Venue) -> None:
    venue.rules(requires_approval=True)
    overdue, waiting = venue.ask("10:00"), venue.ask("11:00")
    played, playing = venue.book("12:00")["id"], venue.book("13:00")["id"]
    venue.overdue(overdue)
    venue.shift(played, hours=-5)
    venue.shift(playing, hours=0)
    while routines.settle_due():
        pass

    def status(reservation_id: str) -> str:
        return str(venue.panel.get(f"/reservations/{reservation_id}")["status"])

    assert [status(x) for x in (overdue, waiting, played, playing)] == [
        "expired", "pending_approval", "completed", "confirmed",
    ]  # fmt: skip
    assert venue.held() == 3
    history = venue.panel.get(f"/reservations/{played}")["history"]
    assert history[-1]["actor_kind"] == "system"


def test_worker_reports_a_mismatch(venue: Venue) -> None:
    world, row = venue.panel.world, venue.book()
    before = routines.check_allocations()
    world.execute("DELETE FROM court_allocations WHERE reservation_id = :id", id=row["id"])
    assert routines.check_allocations() == before + 1
    world.execute(
        "UPDATE reservations SET status = 'cancelled', cancelled_at = now(),"
        " cancelled_by_kind = 'staff' WHERE id = :id",
        id=row["id"],
    )
    assert routines.check_allocations() == before


def test_worker_forgets_old_keys(venue: Venue) -> None:
    world, arena = venue.panel.world, venue.panel.arena
    venue.book()
    count = "SELECT count(*) FROM idempotency_keys WHERE tenant_id = :t"
    routines.clean_up()
    assert world.scalar(count, t=arena.id) == 1
    world.execute(
        "UPDATE idempotency_keys SET expires_at = now() - interval '1 hour' WHERE tenant_id = :t",
        t=arena.id,
    )
    routines.clean_up()
    assert world.scalar(count, t=arena.id) == 0


def test_search_does_not_reveal_a_hidden_phone(world: World) -> None:
    venue = create_venue(world)
    arena = venue.panel.arena
    venue.book("10:00")
    world.execute(
        "DELETE FROM role_permissions WHERE role_id = :r AND permission_key = 'customers.read'",
        r=arena.roles["reception"],
    )
    reception = world.panel(arena, "reception")
    phone = venue.panel.get(f"/customers/{venue.customer}")["phone"]

    def count(who: Panel, search: str) -> int:
        return len(who.get(f"/reservations?search={search}")["items"])

    assert count(venue.panel, phone[-8:]) == 1
    assert count(reception, phone[-8:]) == 0
    assert count(reception, "") == 1


@pytest.mark.parametrize("path", ["/schedule", "/occupancy", "/reservations"])
def test_absurd_dates_are_refused_in_the_panel(world: World, path: str) -> None:
    panel = world.panel(world.alpha)
    for day in ("0001-01-01", "9999-12-31"):
        assert panel.error("GET", f"{path}?from={day}&to={day}")[0] == 422
