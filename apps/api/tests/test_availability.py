"""Disponibilidade e situações da reserva: regras puras, sem banco."""

from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from quadraai.modules.reservations import states
from quadraai.modules.scheduling import availability
from quadraai.modules.scheduling.availability import Period
from quadraai.modules.scheduling.hours import Calendar, Range, Special
from quadraai.modules.scheduling.rules import DEFAULT_RULES

SAO_PAULO = ZoneInfo("America/Sao_Paulo")
MANAUS = ZoneInfo("America/Manaus")
FRIDAY = date(2030, 1, 4)
LONG_AGO = datetime(2029, 12, 20, tzinfo=UTC)


def calendar(*ranges: tuple[int, int], **dates: Any) -> Calendar:
    week = {day: tuple(Range(*item) for item in ranges) for day in range(7)}
    return Calendar(week, None, dates.get("dates", {}), {})


def free(calendar: Calendar, day: date = FRIDAY, **changes: Any) -> list[str]:
    timezone = changes.pop("timezone", SAO_PAULO)
    rules = DEFAULT_RULES | changes.pop("rules", {})
    options = {
        "duration_minutes": 60, "busy": [], "now": LONG_AGO, "online": False,
    } | changes  # fmt: skip
    found = availability.free_periods(calendar, day, rules=rules, timezone=timezone, **options)
    return [item.starts_at.astimezone(timezone).strftime("%H:%M") for item in found]


def at(day: date, clock: str, timezone: ZoneInfo = SAO_PAULO) -> datetime:
    hour, minute = map(int, clock.split(":"))
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=timezone)


def test_starts_follow_each_opening_and_fit_inside_it() -> None:
    assert free(calendar((480, 660), (870, 990))) == ["08:00", "09:00", "10:00", "14:30", "15:30"]
    assert free(calendar((480, 660)), duration_minutes=90) == ["08:00", "09:00"]
    assert free(calendar((480, 660)), rules={"start_step_minutes": 30}, duration_minutes=120) == [
        "08:00", "08:30", "09:00",
    ]  # fmt: skip
    assert free(calendar((480, 660)), duration_minutes=75) == []
    assert free(calendar()) == []


def test_late_night_belongs_to_the_day_of_the_clock() -> None:
    late = calendar((1320, 1500))
    # 00:00 vem da faixa de quinta. 22:00 e 23:00, da faixa de sexta.
    assert free(late) == ["00:00", "22:00", "23:00"]
    closed = calendar((1320, 1500), dates={FRIDAY: Special(())})
    assert free(closed) == ["00:00"]
    assert free(closed, FRIDAY + timedelta(days=1)) == ["22:00", "23:00"]


def test_game_can_cross_midnight_in_an_arena_that_never_closes() -> None:
    assert free(calendar((0, 1440)), duration_minutes=120)[-1] == "23:00"
    assert free(calendar((0, 1380)), duration_minutes=120)[-1] == "21:00"


def test_busy_periods_and_preparation_time() -> None:
    busy = [Period(at(FRIDAY, "10:00"), at(FRIDAY, "11:00"))]
    open_day = calendar((480, 780))
    assert free(open_day, busy=busy) == ["08:00", "09:00", "11:00", "12:00"]
    # O preparo do jogo das 9h invadiria o das 10h.
    assert free(open_day, busy=busy, rules={"buffer_minutes": 15}) == ["08:00", "11:00", "12:00"]


def test_advance_only_limits_who_books_online() -> None:
    now = at(FRIDAY, "09:10")
    open_day = calendar((480, 780))
    assert free(open_day, now=now) == ["10:00", "11:00", "12:00"]
    assert free(open_day, now=now, online=True) == ["11:00", "12:00"]
    rules = {"max_advance_days": 7}
    assert free(open_day, FRIDAY + timedelta(days=7), now=now, online=True, rules=rules)
    assert not free(open_day, FRIDAY + timedelta(days=8), now=now, online=True, rules=rules)
    assert free(open_day, FRIDAY + timedelta(days=8), now=now, rules=rules)


def test_each_arena_uses_its_own_clock() -> None:
    found = availability.offered_starts(calendar((1200, 1260)), FRIDAY, 60, MANAUS)
    assert found == [datetime(2030, 1, 5, 0, tzinfo=UTC)]


def test_daylight_saving_keeps_the_clock_and_the_real_duration() -> None:
    """Em Nova York, 10/03/2030 não tem 02:00 às 03:00."""
    new_york, day = ZoneInfo("America/New_York"), date(2030, 3, 10)
    found = availability.free_periods(
        calendar((0, 300)), day, duration_minutes=60, rules=DEFAULT_RULES, busy=[], now=LONG_AGO,
        timezone=new_york, online=False,
    )  # fmt: skip
    clocks = [item.starts_at.astimezone(new_york).strftime("%H:%M") for item in found]
    assert clocks == ["00:00", "01:00", "03:00", "04:00"]
    assert all(item.ends_at - item.starts_at == timedelta(hours=1) for item in found)


def test_occupancy_counts_only_the_time_for_sale() -> None:
    def span(*hours: tuple[float, float]) -> list[Period]:
        start = datetime(2027, 1, 7, tzinfo=UTC)
        return [Period(start + timedelta(hours=a), start + timedelta(hours=b)) for a, b in hours]

    day = span((0, 24))[0]

    def share(*courts: availability.CourtDay) -> int | None:
        return availability.occupancy(courts, day)

    court = availability.CourtDay
    assert share() is None
    assert share(court([], [], span((10, 11)))) is None
    assert share(court(span((8, 18)), [], [])) == 0
    assert share(court(span((8, 18)), [], span((8, 10), (17, 18)))) == 30
    # Bloqueio não estava à venda, e jogo fora do horário não ocupa o que se vende.
    assert share(court(span((8, 18)), span((8, 13)), span((13, 18), (20, 22)))) == 100
    assert share(court(span((8, 18)), span((6, 20)), [])) is None
    # Cada quadra pesa pelo tempo que abre.
    assert share(court(span((8, 18)), [], span((8, 18))), court(span((8, 38)), [], [])) == 38
    # O que passa da meia-noite conta só até ela.
    assert share(court(span((20, 26)), [], span((22, 26)))) == 50
    # Quase vazio não é vazio, e quase cheio não é cheio.
    assert share(court(span((0, 24)), [], span((10, 10.05)))) == 1
    assert share(court(span((0, 24)), [], span((0, 23.95)))) == 99


def test_staff_problem_names_the_field() -> None:
    opened = [Period(at(FRIDAY, "08:00"), at(FRIDAY, "12:00"))]

    def problem(start: str, minutes: int) -> availability.Problem | None:
        begin = at(FRIDAY, start)
        period = Period(begin, begin + timedelta(minutes=minutes))
        return availability.staff_problem(period, DEFAULT_RULES, opened)

    assert problem("08:20", 90) is None
    wrong = problem("08:00", 45)
    assert wrong and wrong.field == "duration_minutes"
    assert "1h a 3h, de 30 min em 30 min" in wrong.message
    late = problem("11:30", 60)
    assert late and late.field == "starts_at"


@pytest.mark.parametrize("before", list(states.TRANSITIONS))
def test_every_action_leads_to_an_allowed_status(before: states.Status) -> None:
    after = {
        "approve": "confirmed", "reject": "rejected", "cancel": "cancelled",
        "no_show": "no_show", "attended": "completed",
    }  # fmt: skip
    start = datetime(2030, 1, 1, tzinfo=UTC)
    for now in (start - timedelta(hours=1), start + timedelta(minutes=1)):
        for action in states.actions(before, start, now):
            if action != "reschedule":
                assert states.can_change(before, after[action]), (before, action)  # type: ignore[arg-type]


def test_closed_reservations_do_not_come_back() -> None:
    for status in ("rejected", "expired", "cancelled"):
        assert not states.TRANSITIONS[status]
        assert status not in states.OCCUPYING
