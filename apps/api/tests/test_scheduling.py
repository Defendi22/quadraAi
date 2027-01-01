"""Horários, datas especiais, regras de reserva e preços pela API."""

from typing import Any

import pytest

from .world import Panel, World


def court(panel: Panel, name: str = "Quadra 1", **values: Any) -> str:
    return str(panel.ok("POST", "/courts", {"name": name} | values)["id"])


def day(panel: Panel, date: str, court_id: str | None = None) -> tuple[str, list[list[int]]]:
    query = f"&court_id={court_id}" if court_id else ""
    found = panel.get(f"/operating-hours/day?date={date}{query}")
    return found["source"], [[r["open_minute"], r["close_minute"]] for r in found["ranges"]]


def ranges(*items: tuple[int, int, int]) -> list[dict[str, int]]:
    return [{"weekday": d, "open_minute": a, "close_minute": b} for d, a, b in items]


FRIDAY = "2030-01-04"


def test_most_specific_hours_win(world: World) -> None:
    panel = world.panel()
    one, two = court(panel, "Um"), court(panel, "Dois")
    panel.ok("PUT", "/operating-hours", {"version": 1, "ranges": ranges((5, 840, 1500))})
    assert day(panel, FRIDAY, one) == ("arena_week", [[840, 1500]])

    own = {"version": 0, "ranges": ranges((5, 600, 720), (5, 480, 540))}
    panel.ok("PUT", f"/operating-hours/courts/{one}", own)
    assert day(panel, FRIDAY, one) == ("court_week", [[480, 540], [600, 720]])
    assert day(panel, FRIDAY, two) == ("arena_week", [[840, 1500]])

    panel.ok("POST", "/special-dates", {"date": FRIDAY, "is_closed": True, "label": "Reforma"})
    assert day(panel, FRIDAY, one) == ("arena_date", [])
    short = {"open_minute": 540, "close_minute": 600}
    special = {"date": FRIDAY, "court_id": one, "is_closed": False, "ranges": [short]}
    created = panel.ok("POST", "/special-dates", special)
    assert day(panel, FRIDAY, one) == ("court_date", [[540, 600]])
    assert day(panel, FRIDAY, two) == ("arena_date", [])

    assert panel.error("POST", "/special-dates", special)[1] == "date_taken"
    assert len(panel.get("/special-dates?year=2030")) == 2
    panel.ok("DELETE", f"/special-dates/{created['id']}")
    panel.ok("DELETE", f"/operating-hours/courts/{one}")
    assert panel.error("DELETE", f"/operating-hours/courts/{one}")[0] == 404
    assert day(panel, "2030-01-11", one) == ("arena_week", [[840, 1500]])


def test_hours_versions(world: World) -> None:
    panel = world.panel()
    body = {"version": 1, "ranges": ranges((1, 480, 1320))}
    assert panel.ok("PUT", "/operating-hours", body)["arena"]["version"] == 2
    assert panel.error("PUT", "/operating-hours", body)[1] == "version_conflict"
    changes = panel.get("/audit-logs?limit=1")["items"][0]["changes"]
    assert changes["domingo"] == [["08:00-22:00"], []]
    assert "segunda" not in changes
    # Zero só serve para criar a semana de uma quadra.
    url = f"/operating-hours/courts/{court(panel)}"
    panel.ok("PUT", url, {"version": 0, "ranges": []})
    assert panel.error("PUT", url, {"version": 0, "ranges": []})[1] == "version_conflict"


@pytest.mark.parametrize(
    "items",
    [
        ranges((1, 480, 720), (1, 700, 900)),
        ranges((5, 840, 1500), (6, 30, 600)),
        ranges((1, 720, 480)),
        ranges((1, 100, 1600)),
        ranges((7, 480, 720)),
        ranges((1, 0, 2881)),
    ],
    ids=["sobreposta", "madrugada", "invertida", "mais de 24h", "dia 7", "além do limite"],
)
def test_wrong_hours_are_refused(world: World, items: Any) -> None:
    panel = world.panel(world.alpha)
    version = panel.get("/operating-hours")["arena"]["version"]
    assert panel.error("PUT", "/operating-hours", {"version": version, "ranges": items})[0] == 422


def test_special_date_is_closed_or_has_hours(world: World) -> None:
    panel = world.panel(world.alpha)
    span = {"open_minute": 480, "close_minute": 600}
    for wrong in ({"is_closed": True, "ranges": [span]}, {"is_closed": False}):
        assert panel.error("POST", "/special-dates", {"date": FRIDAY} | wrong)[0] == 422
    twice = {"date": FRIDAY, "is_closed": False, "ranges": [span, span]}
    assert list(panel.error("POST", "/special-dates", twice)[2]) == ["ranges"]
    names = {item["name"] for item in panel.get("/special-dates/holidays?year=2030")}
    assert {"Natal", "Corpus Christi"} <= names


def test_rules_inheritance(world: World) -> None:
    panel = world.panel()
    one = court(panel)
    url = f"/booking-rules/courts/{one}"
    saved = panel.ok("PUT", url, {"version": 0, "buffer_minutes": 15, "requires_approval": False})
    found = saved["courts"][0]
    assert found["overrides"]["max_advance_days"] is None
    assert found["effective"]["buffer_minutes"] == 15
    assert found["effective"]["max_advance_days"] == 30

    # O padrão muda: a quadra acompanha só o que herdou.
    default = saved["default"] | {"version": 1}
    change = {"max_advance_days": 60, "buffer_minutes": 5, "requires_approval": True}
    found = panel.ok("PUT", "/booking-rules", default | change)["courts"][0]["effective"]
    assert (found["max_advance_days"], found["buffer_minutes"]) == (60, 15)
    assert found["requires_approval"] is False

    panel.ok("DELETE", url)
    assert panel.get("/booking-rules")["courts"] == []
    assert panel.error("DELETE", url)[0] == 404


def test_default_cannot_break_a_court_that_inherits_part_of_it(world: World) -> None:
    panel = world.panel()
    url = f"/booking-rules/courts/{court(panel, 'Central')}"
    assert list(panel.error("PUT", url, {"version": 0, "min_duration_minutes": 240})[2]) == [
        "max_duration_minutes"
    ]
    panel.ok("PUT", url, {"version": 0, "min_duration_minutes": 120})
    default = panel.get("/booking-rules")["default"] | {"version": 1, "max_duration_minutes": 90}
    fields = panel.error("PUT", "/booking-rules", default)[2]
    assert fields["max_duration_minutes"].startswith("Central: ")


NIGHT = {
    "name": "Noite", "weekdays": [5, 1, 5], "start_minute": 1080, "end_minute": 1440,
    "price_cents": 14000,
}  # fmt: skip


def test_price_simulation(world: World) -> None:
    panel = world.panel()
    one = court(panel, base_price_cents=10000)
    rule = panel.ok("POST", "/pricing-rules", NIGHT)
    assert rule["weekdays"] == [1, 5]
    ask = {"court_id": one, "starts_at": f"{FRIDAY}T17:30:00-03:00", "duration_minutes": 90}
    found = panel.ok("POST", "/pricing-rules/simulate", ask)
    assert found["total_cents"] == 19000
    assert [line["name"] for line in found["lines"]] == ["Preço base", "Noite"]

    url = f"/pricing-rules/{rule['id']}"
    panel.ok("PATCH", url, {"version": 1, "is_active": False})
    assert panel.ok("POST", "/pricing-rules/simulate", ask)["total_cents"] == 15000
    panel.ok("DELETE", url)
    assert panel.get("/pricing-rules") == []
    no_zone = ask | {"starts_at": f"{FRIDAY}T17:30:00"}
    assert panel.error("POST", "/pricing-rules/simulate", no_zone)[0] == 422


def test_price_week_follows_hours_and_rules(world: World) -> None:
    panel = world.panel()
    one = court(panel, base_price_cents=10000)
    # Sexta passa da meia-noite, e sábado tem intervalo. A arena fecha em uma data.
    week = ranges((5, 840, 1500), (6, 480, 720), (6, 840, 1200))
    panel.ok("PUT", "/operating-hours", {"version": 1, "ranges": week})
    panel.ok("POST", "/special-dates", {"date": "2030-01-12", "is_closed": True})
    rule = panel.ok("POST", "/pricing-rules", NIGHT)
    off = panel.ok("POST", "/pricing-rules", NIGHT | {"name": "Desligada", "is_active": False})

    url = f"/pricing-rules/week?court_id={one}"
    days = panel.get(f"{url}&start={FRIDAY}")
    assert [d["date"] for d in days] == [f"2030-01-{n:02}" for n in range(4, 11)]
    assert off["id"] not in {s["rule_id"] for d in days for s in d["segments"]}

    def view(found: Any) -> list[tuple[int, int, int]]:
        return [(s["start_minute"], s["end_minute"], s["price_cents"]) for s in found["segments"]]

    # A madrugada fica no dia em que a faixa começou. A regra para à meia-noite.
    assert view(days[0]) == [(840, 1080, 10000), (1080, 1440, 14000), (1440, 1500, 10000)]
    assert [s["rule_id"] for s in days[0]["segments"]] == [None, rule["id"], None]
    assert view(days[1]) == [(480, 720, 10000), (840, 1200, 10000)]
    assert view(days[2]) == []
    assert view(panel.get(f"{url}&start=2030-01-12")[0]) == []
    assert panel.error("GET", f"{url}&start=0001-01-01")[0] == 422
    assert panel.error("GET", f"/pricing-rules/week?start={FRIDAY}")[0] == 422


def test_price_uses_the_arena_clock(world: World) -> None:
    panel = world.panel()
    one = court(panel, base_price_cents=10000)
    panel.ok("POST", "/pricing-rules", NIGHT)
    ask = {"court_id": one, "starts_at": f"{FRIDAY}T21:30:00Z", "duration_minutes": 60}
    assert panel.ok("POST", "/pricing-rules/simulate", ask)["total_cents"] == 14000
    # Em Manaus ainda são 17:30.
    settings = {"version": 1, "name": "Arena Teste", "timezone": "America/Manaus"}
    panel.ok("PUT", "/settings", settings)
    assert panel.ok("POST", "/pricing-rules/simulate", ask)["total_cents"] == 12000


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"end_minute": 1080}, "end_minute"),
        ({"start_minute": 10, "end_minute": 1500}, "end_minute"),
        ({"valid_from": "2030-02-01", "valid_until": "2030-01-01"}, "valid_until"),
        ({"weekdays": []}, "weekdays"),
        ({"price_cents": -1}, "price_cents"),
    ],
)
def test_wrong_price_rules(world: World, change: Any, field: str) -> None:
    status, _, fields = world.panel(world.alpha).error("POST", "/pricing-rules", NIGHT | change)
    assert (status, list(fields)) == (422, [field])


def test_updating_a_rule_checks_the_result(world: World) -> None:
    panel = world.panel()
    url = f"/pricing-rules/{panel.ok('POST', '/pricing-rules', NIGHT)['id']}"
    # Sozinho o valor é válido, mas fica antes do início que já está salvo.
    assert list(panel.error("PATCH", url, {"version": 1, "end_minute": 600})[2]) == ["end_minute"]
    assert panel.ok("PATCH", url, {"version": 1, "end_minute": 1500})["version"] == 2
