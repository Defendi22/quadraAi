"""Horário fixo semanal pela API e pela rotina do worker (PLAN.md, seção 11.8)."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from quadraai.modules.reservations import routines
from quadraai.modules.reservations.recurrence import game, is_over, weekly, window_end

from .test_reservations import Venue, at, create_venue, race, second_court
from .world import World

ZONE = ZoneInfo("America/Sao_Paulo")
TODAY = datetime.now(ZONE).date()
FIRST = TODAY + timedelta(days=2)


def week(number: int) -> date:
    return FIRST + timedelta(weeks=number)


@dataclass(frozen=True)
class Weekly:
    venue: Venue

    def body(self, **changes: Any) -> dict[str, Any]:
        return {
            "court_id": self.venue.court, "modality_id": self.venue.modality,
            "customer_id": self.venue.customer, "starts_on": str(FIRST), "start_minute": 1140,
            "duration_minutes": 60,
        } | changes  # fmt: skip

    def slot(self, **changes: Any) -> dict[str, Any]:
        found = self.body(**changes)
        del found["customer_id"]
        return found

    def start(self, **changes: Any) -> Any:
        return self.venue.panel.ok("POST", "/recurring", self.body(**changes))

    def refuse(self, **changes: Any) -> tuple[int, str, dict[str, str]]:
        return self.venue.panel.error("POST", "/recurring", self.body(**changes))

    def problems(self, **changes: Any) -> dict[str, str]:
        found = self.venue.panel.ok("POST", "/recurring/preview", self.slot(**changes))
        return {item["date"]: item["problem"] for item in found["dates"] if item["problem"]}

    def get(self, recurring_id: str) -> Any:
        return self.venue.panel.get(f"/recurring/{recurring_id}")

    def end(self, recurring_id: str, **body: Any) -> Any:
        return self.venue.panel.ok("POST", f"/recurring/{recurring_id}/end", body)

    def later(self, recurring_id: str, weeks: int) -> None:
        """Como se estas semanas tivessem passado desde a criação."""
        world = self.venue.panel.world
        statements = (
            "UPDATE recurring_reservations SET starts_on = starts_on - :d,"
            " generated_until = generated_until - :d, ends_on = ends_on - :d WHERE id = :id",
            "UPDATE court_allocations SET period = tstzrange("
            " lower(period) - make_interval(days => :d), upper(period) - make_interval(days => :d))"
            " WHERE reservation_id IN (SELECT id FROM reservations WHERE recurring_id = :id)",
            "UPDATE reservations SET recurring_on = recurring_on - :d,"
            " starts_at = starts_at - make_interval(days => :d),"
            " ends_at = ends_at - make_interval(days => :d) WHERE recurring_id = :id",
        )
        # As regras de não repetir são conferidas linha a linha. Passar por uma data distante evita
        # que um jogo esbarre no seguinte, que ainda não andou.
        far = 7 * 1000
        for days_back in (far, 7 * weeks - far):
            for statement in statements:
                world.execute(statement, id=recurring_id, d=days_back)

    def renew(self) -> None:
        following = routines.extend_recurring()
        while following:
            following = routines.extend_recurring(following)


@pytest.fixture
def fixed(world: World) -> Weekly:
    venue = create_venue(world)
    venue.panel.ok("PUT", "/modules/recurring", {"enabled": True})
    return Weekly(venue)


def days(detail: Any, status: str = "confirmed") -> list[date]:
    return [
        datetime.fromisoformat(item["starts_at"]).astimezone(ZONE).date()
        for item in detail["games"]
        if item["status"] == status
    ]


# Regras puras -----------------------------------------------------------------------------


def test_weekly_dates() -> None:
    first = date(2027, 3, 2)
    assert weekly(first, window_end(first), None) == [first + timedelta(weeks=n) for n in range(8)]
    assert weekly(first, window_end(first), date(2027, 3, 16)) == [
        date(2027, 3, 2), date(2027, 3, 9), date(2027, 3, 16),
    ]  # fmt: skip
    assert weekly(first, date(2027, 3, 1), None) == []
    assert weekly(first, date(2027, 1, 1), None) == []


def test_clock_time_survives_daylight_saving() -> None:
    """O jogo continua às 19h na parede, mesmo que a distância em horas mude."""
    lisbon = ZoneInfo("Europe/Lisbon")
    before, after = (game(day, 1140, 60, lisbon) for day in (date(2027, 3, 23), date(2027, 3, 30)))
    assert after.starts_at - before.starts_at == timedelta(days=7, hours=-1)


def test_when_it_is_over() -> None:
    today = date(2027, 3, 2)
    assert not is_over(None, None, today)
    assert not is_over(today, None, today)
    assert is_over(today - timedelta(days=1), None, today)
    assert is_over(None, datetime.now(UTC), today)


# Criação ----------------------------------------------------------------------------------


def test_eight_weeks_of_games(fixed: Weekly) -> None:
    """CA-28, sem conflito: oito reservas comuns, com preço e ocupação próprios."""
    venue = fixed.venue
    found = venue.panel.ok("POST", "/recurring/preview", fixed.slot())
    assert [item["date"] for item in found["dates"]] == [str(week(n)) for n in range(8)]
    assert found["price_cents"] == 10000
    assert venue.held() == 0

    row = fixed.start(quoted_price_cents=10000)
    assert days(row) == [week(n) for n in range(8)]
    assert (row["weekday"], row["active"], row["skipped"]) == (FIRST.isoweekday() % 7, True, [])
    assert venue.held() == 8
    listed = venue.panel.get("/recurring")
    assert [item["id"] for item in listed] == [row["id"]]
    assert listed[0]["next_starts_at"] == row["games"][0]["starts_at"]

    one = venue.panel.get(f"/reservations/{row['games'][0]['reservation_id']}")
    assert (one["source"], one["recurring_id"]) == ("recurring", row["id"])
    assert (one["total_cents"], one["deposit_cents"]) == (10000, 0)
    assert one["history"][0]["actor_kind"] == "staff"
    # A proteção contra conflito é a de sempre.
    assert venue.refuse("19:30", starts_at=at("19:30", week(3)))[1] == "slot_unavailable"
    trail = venue.panel.get("/audit-logs?limit=5")["items"]
    assert "recurring.created" in {item["action"] for item in trail}


def test_conflicts_are_listed_and_skipped(fixed: Weekly) -> None:
    """CA-28: lista as datas em conflito, e a equipe escolhe pular ou desistir."""
    venue = fixed.venue
    venue.book("19:00", starts_at=at("19:30", week(2)))
    closed = {"date": str(week(5)), "is_closed": True, "label": "Feriado"}
    venue.panel.ok("POST", "/special-dates", closed)
    problems = fixed.problems()
    assert list(problems) == [str(week(2)), str(week(5))]
    assert "reserva" in problems[str(week(2))]
    assert "aberta" in problems[str(week(5))]

    assert fixed.refuse()[:2] == (409, "conflicts_changed")
    assert fixed.refuse(skip=[str(week(2))])[:2] == (409, "conflicts_changed")
    assert venue.held() == 1
    row = fixed.start(skip=list(problems))
    assert days(row) == [week(n) for n in (0, 1, 3, 4, 6, 7)]
    assert [(item["date"], item["seen"]) for item in row["skipped"]] == [
        (str(week(2)), True), (str(week(5)), True),
    ]  # fmt: skip


def test_nothing_left_to_play(fixed: Weekly) -> None:
    every = [str(week(n)) for n in range(8)]
    assert list(fixed.problems(start_minute=180)) == every
    assert fixed.refuse(start_minute=180, skip=every)[:2] == (422, "no_dates_left")
    assert fixed.venue.held() == 0


def test_refusals(fixed: Weekly) -> None:
    yesterday, far = str(TODAY - timedelta(days=1)), str(TODAY + timedelta(days=91))
    assert list(fixed.refuse(starts_on=yesterday)[2]) == ["starts_on"]
    assert list(fixed.refuse(starts_on=far)[2]) == ["starts_on"]
    assert list(fixed.refuse(ends_on=str(TODAY))[2]) == ["ends_on"]
    assert fixed.refuse(starts_on="0001-01-01")[0] == 422
    assert fixed.refuse(start_minute=1440)[0] == 422
    assert fixed.refuse(customer_id=None)[0] == 422
    assert fixed.refuse(quoted_price_cents=9000)[:2] == (409, "price_changed")
    panel, venue = fixed.venue.panel, fixed.venue
    other = panel.ok("POST", "/modalities", {"name": "Vôlei"})["id"]
    assert list(fixed.refuse(modality_id=other)[2]) == ["modality_id"]
    version = panel.get(f"/courts/{venue.court}")["version"]
    panel.ok("PATCH", f"/courts/{venue.court}", {"version": version, "status": "inactive"})
    assert list(fixed.refuse()[2]) == ["court_id"]


def test_end_date_limits_the_games(fixed: Weekly) -> None:
    row = fixed.start(ends_on=str(week(2)))
    assert days(row) == [week(0), week(1), week(2)]
    fixed.later(row["id"], 2)
    fixed.renew()
    assert len(fixed.get(row["id"])["games"]) == 1


def test_price_is_the_agreed_one(fixed: Weekly) -> None:
    """Mudar a tabela não muda o combinado, nem nos jogos que a rotina ainda vai criar."""
    venue = fixed.venue
    row = fixed.start()
    version = venue.panel.get(f"/courts/{venue.court}")["version"]
    body = {"version": version, "base_price_cents": 15000}
    venue.panel.ok("PATCH", f"/courts/{venue.court}", body)
    fixed.later(row["id"], 1)
    fixed.renew()
    last = fixed.get(row["id"])["games"][-1]["reservation_id"]
    assert venue.panel.get(f"/reservations/{last}")["total_cents"] == 10000


def test_same_key_creates_once(fixed: Weekly) -> None:
    panel = fixed.venue.panel
    headers = panel.world.headers(panel.email) | {"Idempotency-Key": "toque-duplo"}
    url = f"/api/v1/tenants/{panel.arena.id}/recurring"
    body = fixed.body(customer_id=None, new_customer={"name": "Téo Luz"})
    found = race([lambda: panel.world.client.post(url, headers=headers, json=body)] * 4)
    assert {r.status_code for r in found} == {201}
    assert len({r.json()["id"] for r in found}) == 1
    assert fixed.venue.held() == 8


def test_race_for_one_of_the_dates(fixed: Weekly) -> None:
    """Uma reserva avulsa e o horário fixo ao mesmo tempo: nunca ficam os dois."""
    venue = fixed.venue
    venue.panel.get("/context")
    calls: list[Callable[[], Any]] = [
        lambda: venue.panel.call("POST", "/recurring", fixed.body()),
        lambda: venue.panel.call(
            "POST", "/reservations", venue.booking(starts_at=at("19:00", week(4)))
        ),
    ]
    found = race(calls)
    assert sorted(r.status_code for r in found) == [201, 409]
    assert venue.held() == (8 if found[0].status_code == 201 else 1)


def test_later_dates_of_another_series_count(fixed: Weekly) -> None:
    """Além da janela ainda não há reserva, mas a data já está prometida."""
    fixed.start()
    ahead = str(FIRST + timedelta(weeks=10))
    problems = fixed.problems(starts_on=ahead, start_minute=1170)
    assert len(problems) == 8
    assert "horário fixo" in next(iter(problems.values()))
    assert fixed.problems(starts_on=ahead, start_minute=1200) == {}


# Renovação --------------------------------------------------------------------------------


def test_window_moves_with_the_weeks(fixed: Weekly) -> None:
    row = fixed.start()
    fixed.later(row["id"], 2)
    fixed.renew()
    found = fixed.get(row["id"])
    assert days(found)[-1] == week(7)
    assert len(days(found)) == 8
    detail = fixed.venue.panel.get(f"/reservations/{found['games'][-1]['reservation_id']}")
    assert detail["history"][0]["actor_kind"] == "system"
    # Repetir não cria de novo.
    fixed.renew()
    assert fixed.venue.held() == 10
    assert routines.check_allocations() == 0


def test_conflict_found_later_only_skips_the_date(fixed: Weekly) -> None:
    venue = fixed.venue
    row = fixed.start()
    fixed.later(row["id"], 2)
    venue.book(starts_at=at("19:00", week(6)))
    fixed.renew()
    found = fixed.get(row["id"])
    assert days(found)[-1] == week(7)
    assert week(6) not in days(found)
    assert [(item["date"], item["seen"]) for item in found["skipped"]] == [
        (str(week(6)), False),
    ]  # fmt: skip
    assert venue.panel.get("/recurring")[0]["skipped"] == found["skipped"]
    # Quem falou com o cliente dispensa o aviso. A data continua na lista.
    url = f"/recurring/{row['id']}/skips/seen"
    other = venue.panel.ok("POST", url, {"dates": [str(week(5))]})
    assert not other["skipped"][0]["seen"]
    seen = venue.panel.ok("POST", url, {"dates": [str(week(6))]})
    assert [item["seen"] for item in seen["skipped"]] == [True]


def test_court_out_of_use_skips_with_the_reason(fixed: Weekly) -> None:
    panel, court = fixed.venue.panel, fixed.venue.court
    row = fixed.start()
    fixed.later(row["id"], 1)
    version = panel.get(f"/courts/{court}")["version"]
    panel.ok("PATCH", f"/courts/{court}", {"version": version, "status": "inactive"})
    fixed.renew()
    assert fixed.get(row["id"])["skipped"][0]["reason"] == "Esta quadra está fora de uso."


def test_cancelled_date_does_not_come_back(fixed: Weekly) -> None:
    row = fixed.start()
    last = row["games"][-1]["reservation_id"]
    fixed.venue.panel.ok("POST", f"/reservations/{last}/cancel", {"reason": "Viagem"})
    fixed.later(row["id"], 1)
    fixed.renew()
    assert len(days(fixed.get(row["id"]))) == 7


def test_module_off_pauses_and_resumes(fixed: Weekly) -> None:
    panel = fixed.venue.panel
    row = fixed.start()
    fixed.later(row["id"], 3)
    panel.ok("PUT", "/modules/recurring", {"enabled": False})
    fixed.renew()
    assert len(days(fixed.get(row["id"]))) == 5
    assert fixed.refuse()[:2] == (403, "module_disabled")
    assert panel.error("POST", "/recurring/preview", fixed.slot())[1] == "module_disabled"
    panel.ok("PUT", "/modules/recurring", {"enabled": True})
    fixed.renew()
    assert len(days(fixed.get(row["id"]))) == 8
    # Encerrar não depende do módulo: os jogos marcados continuam lá.
    panel.ok("PUT", "/modules/recurring", {"enabled": False})
    assert not fixed.end(row["id"])["active"]


def test_long_pause_leaves_no_past_games(fixed: Weekly) -> None:
    row = fixed.start()
    fixed.later(row["id"], 12)
    fixed.renew()
    found = fixed.get(row["id"])
    assert days(found) == [week(n) for n in range(8)]
    assert found["skipped"] == []
    assert fixed.venue.held() == 16


def test_suspended_arena_is_left_alone(fixed: Weekly) -> None:
    world, arena = fixed.venue.panel.world, fixed.venue.panel.arena
    row = fixed.start()
    fixed.later(row["id"], 1)
    world.execute("UPDATE tenants SET status = 'suspended' WHERE id = :t", t=arena.id)
    fixed.renew()
    assert len(days(fixed.get(row["id"]))) == 7


# Encerramento -----------------------------------------------------------------------------


def test_end_now_cancels_what_is_ahead(fixed: Weekly) -> None:
    panel = fixed.venue.panel
    row = fixed.start()
    fixed.later(row["id"], 2)
    found = fixed.end(row["id"])
    assert (found["active"], found["next_starts_at"], days(found)) == (False, None, [])
    # Os dois que passaram continuam como estavam.
    assert fixed.venue.held() == 2
    one = panel.get(f"/reservations/{found['games'][0]['reservation_id']}")
    assert (one["status"], one["cancel_reason"]) == ("cancelled", "Horário fixo encerrado")
    assert panel.get("/recurring") == []
    assert panel.error("POST", f"/recurring/{row['id']}/end", {})[:2] == (409, "recurring_ended")
    fixed.renew()
    assert fixed.venue.held() == 2


def test_end_on_a_date(fixed: Weekly) -> None:
    panel = fixed.venue.panel
    row = fixed.start()
    url = f"/recurring/{row['id']}/end"
    assert list(panel.error("POST", url, {"ends_on": str(TODAY)})[2]) == ["ends_on"]
    found = fixed.end(row["id"], ends_on=str(week(3)))
    assert days(found) == [week(n) for n in range(4)]
    assert (found["active"], found["ends_on"]) == (True, str(week(3)))
    # Só dá para antecipar o fim: os jogos depois dele já foram cancelados.
    assert list(panel.error("POST", url, {"ends_on": str(week(5))})[2]) == ["ends_on"]
    assert len(days(fixed.end(row["id"], ends_on=str(week(1))))) == 2


def test_moved_game_follows_its_new_date(fixed: Weekly) -> None:
    panel, venue = fixed.venue.panel, fixed.venue
    row = fixed.start()
    game_id = row["games"][1]["reservation_id"]
    version = panel.get(f"/reservations/{game_id}")["version"]
    moved = {
        "version": version, "court_id": venue.court, "duration_minutes": 60,
        "starts_at": at("10:00", week(3)),
    }  # fmt: skip
    panel.ok("POST", f"/reservations/{game_id}/reschedule", moved)
    found = fixed.end(row["id"], ends_on=str(week(2)))
    assert days(found) == [week(0), week(2)]


# Vizinhos ---------------------------------------------------------------------------------


def test_customer_and_court_wait_for_the_end(fixed: Weekly) -> None:
    panel, venue = fixed.venue.panel, fixed.venue
    row = fixed.start(court_id=second_court(venue))
    for item in row["games"]:
        panel.ok(
            "POST", f"/reservations/{item['reservation_id']}/cancel", {"reason": "Sem jogo"}
        )  # fmt: skip
    archive = f"/courts/{row['court_id']}/archive"
    assert panel.error("POST", archive)[:2] == (409, "court_has_recurring")
    person = f"/customers/{venue.customer}"
    body = {"version": panel.get(person)["version"]}
    assert panel.error("POST", f"{person}/anonymize", body)[:2] == (409, "customer_has_recurring")
    fixed.end(row["id"])
    panel.ok("POST", archive)
    panel.ok("POST", f"{person}/anonymize", body)
    assert panel.get(f"/recurring/{row['id']}")["customer"]["phone"] is None


def test_who_sees_and_who_does(fixed: Weekly) -> None:
    row = fixed.start()
    reception, finance = (
        fixed.venue.as_role("reception").panel,
        fixed.venue.as_role("finance").panel,
    )
    assert reception.get("/recurring")[0]["id"] == row["id"]
    reception.ok("POST", "/recurring/preview", fixed.slot(start_minute=600))
    url = f"/recurring/{row['id']}/end"
    assert finance.error("POST", url, {})[:2] == (403, "permission_denied")
    assert finance.error("POST", "/recurring", fixed.body())[:2] == (403, "permission_denied")
    reception.ok("POST", url, {})
