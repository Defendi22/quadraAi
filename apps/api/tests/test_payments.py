"""Pagamentos, devoluções e pendências registrados pela equipe (PLAN.md, seção 12.2)."""

from collections import Counter
from datetime import date, datetime, timedelta
from typing import Any
from uuid import uuid7
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from quadraai.core.db import transaction

from .test_customers import audited
from .test_reservations import Venue, create_venue, race
from .world import World

TODAY = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
DEPOSIT = {
    "version": 1, "policy": "deposit", "deposit_type": "percent", "deposit_value": 30,
    "pix_key": "arena@example.com", "pix_key_type": "email", "pix_holder_name": "Arena Sol",
}  # fmt: skip


def money(cents: int, **changes: Any) -> dict[str, Any]:
    return {"method": "pix", "amount_cents": cents, "paid_on": str(TODAY)} | changes


def pay(venue: Venue, row: Any, cents: int, **changes: Any) -> Any:
    return venue.panel.ok("POST", f"/reservations/{row['id']}/payments", money(cents, **changes))


def refund(venue: Venue, row: Any, cents: int, **changes: Any) -> Any:
    return venue.panel.ok("POST", f"/reservations/{row['id']}/refunds", money(cents, **changes))


def account(venue: Venue, row: Any) -> Any:
    return venue.panel.get(f"/reservations/{row['id']}/payments")


def cancel(venue: Venue, row: Any) -> None:
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Choveu"})


def pending(venue: Venue) -> dict[str, tuple[int, int]]:
    rows = venue.panel.get("/payments/pending/totals")
    return {row["due"]: (row["count"], row["total_cents"]) for row in rows}


def codes(venue: Venue, due: str) -> list[str]:
    return [item["code"] for item in venue.panel.get(f"/payments/pending?due={due}")["items"]]


@pytest.fixture
def venue(world: World) -> Venue:
    venue = create_venue(world)
    venue.panel.ok("PUT", "/modules/finance", {"enabled": True})
    # Como se o módulo estivesse em uso há um mês.
    world.execute(
        "UPDATE tenant_modules SET updated_at = now() - interval '30 days' WHERE tenant_id = :t",
        t=venue.panel.arena.id,
    )
    return venue


# Saldo ------------------------------------------------------------------------------------


def test_deposit_then_the_rest(venue: Venue) -> None:
    """CA-29: sinal antes, saldo depois, e o sistema sabe o que falta em cada momento."""
    venue.panel.ok("PUT", "/payment-settings", DEPOSIT)
    row = venue.book()
    found = account(venue, row)
    assert (found["situation"], found["due"], found["due_cents"]) == ("unpaid", "deposit", 3000)

    found = pay(venue, row, 3000)
    assert (found["situation"], found["due"], found["missing_cents"]) == ("partial", None, 7000)

    venue.shift(row["id"], hours=-2)
    found = account(venue, row)
    assert (found["due"], found["due_cents"]) == ("receive", 7000)

    found = pay(venue, row, 7000, method="cash")
    assert (found["situation"], found["due"], found["missing_cents"]) == ("paid", None, 0)
    assert [(x["method"], x["amount_cents"], x["can_void"]) for x in found["entries"]] == [
        ("pix", 3000, True), ("cash", 7000, True),
    ]  # fmt: skip


def test_no_entry_passes_what_is_owed(venue: Venue) -> None:
    row = venue.book()
    url = f"/reservations/{row['id']}"
    error = venue.panel.error
    assert list(error("POST", f"{url}/payments", money(10001))[2]) == ["amount_cents"]
    assert list(error("POST", f"{url}/refunds", money(1))[2]) == ["amount_cents"]
    pay(venue, row, 6000)
    assert list(error("POST", f"{url}/payments", money(4001))[2]) == ["amount_cents"]
    assert list(error("POST", f"{url}/refunds", money(6001))[2]) == ["amount_cents"]
    for cents in (0, -5, 10_000_001):
        assert error("POST", f"{url}/payments", money(cents))[0] == 422


def test_date_of_the_money(venue: Venue) -> None:
    row = venue.book()
    url = f"/reservations/{row['id']}/payments"
    for wrong in (TODAY + timedelta(days=1), TODAY - timedelta(days=400)):
        assert list(venue.panel.error("POST", url, money(100, paid_on=str(wrong)))[2]) == [
            "paid_on"
        ]
    yesterday = str(TODAY - timedelta(days=1))
    assert pay(venue, row, 100, paid_on=yesterday)["entries"][0]["paid_on"] == yesterday


def test_only_a_confirmed_booking_receives(venue: Venue) -> None:
    venue.rules(requires_approval=True)
    asked = venue.ask()
    url = f"/reservations/{asked}/payments"
    assert venue.panel.error("POST", url, money(100))[:2] == (409, "payment_not_allowed")
    venue.panel.ok("POST", f"/reservations/{asked}/approve")
    assert venue.panel.ok("POST", url, money(100))["net_cents"] == 100


def test_cancelled_booking_asks_for_the_money_back(venue: Venue) -> None:
    row = venue.book()
    pay(venue, row, 10000)
    cancel(venue, row)
    found = account(venue, row)
    assert (found["due"], found["due_cents"], found["cancelled_late"]) == ("refund", 10000, False)
    assert refund(venue, row, 4000)["due_cents"] == 6000
    found = refund(venue, row, 6000)
    assert (found["situation"], found["due"], found["net_cents"]) == ("refunded", None, 0)


def test_pix_that_arrived_before_the_cancellation(venue: Venue) -> None:
    row = venue.book()
    venue.shift(row["id"], hours=1)
    cancel(venue, row)
    found = pay(venue, row, 10000)
    assert (found["due"], found["cancelled_late"]) == ("refund", True)


def test_cheaper_slot_leaves_an_excess(venue: Venue) -> None:
    row = venue.book(duration_minutes=120)
    pay(venue, row, 20000)
    body = {**venue.slot("15:00"), "version": row["version"]}
    venue.panel.ok("POST", f"/reservations/{row['id']}/reschedule", body)
    found = account(venue, row)
    assert (found["total_cents"], found["due"], found["due_cents"]) == (10000, "refund", 10000)
    assert found["situation"] == "paid"


# Cancelar lançamento e encerrar a conta ---------------------------------------------------


def test_wrong_entry_is_voided_and_stays_visible(venue: Venue) -> None:
    row = venue.book()
    entry = pay(venue, row, 9000)["entries"][0]
    url = f"/payments/{entry['id']}/void"
    assert venue.panel.error("POST", url, {"reason": ""})[0] == 422
    found = venue.panel.ok("POST", url, {"reason": "Valor errado"})
    assert (found["paid_cents"], found["situation"]) == (0, "unpaid")
    (kept,) = found["entries"]
    assert (kept["void_reason"], kept["voided_by"], kept["can_void"]) == (
        "Valor errado", "Pessoa Teste", False,
    )  # fmt: skip
    # Repetir não muda o motivo nem registra outra vez.
    again = venue.panel.ok("POST", url, {"reason": "Outro motivo"})
    assert again["entries"][0]["void_reason"] == "Valor errado"
    assert pay(venue, row, 10000)["situation"] == "paid"


def test_refunded_payment_is_not_voided_first(venue: Venue) -> None:
    row = venue.book()
    entry = pay(venue, row, 5000)["entries"][0]
    back = refund(venue, row, 2000)["entries"][1]
    void = {"reason": "Engano"}
    assert venue.panel.error("POST", f"/payments/{entry['id']}/void", void)[:2] == (
        409, "refund_depends_on_payment",
    )  # fmt: skip
    venue.panel.ok("POST", f"/payments/{back['id']}/void", void)
    assert venue.panel.ok("POST", f"/payments/{entry['id']}/void", void)["net_cents"] == 0


def test_account_closed_as_it_is(venue: Venue) -> None:
    row = venue.book()
    url = f"/reservations/{row['id']}/account"
    assert venue.panel.error("POST", url, {"closed": True})[:2] == (409, "nothing_due")
    venue.shift(row["id"], hours=-2)
    assert pending(venue) == {"receive": (1, 10000)}
    found = venue.panel.ok("POST", url, {"closed": True})
    assert (found["due"], found["missing_cents"]) == (None, 10000) and found["closed_at"]
    assert pending(venue) == {}
    assert venue.panel.ok("POST", url, {"closed": False})["due"] == "receive"

    venue.panel.ok("POST", url, {"closed": True})
    # Dinheiro novo reabre a conta.
    found = pay(venue, row, 1000)
    assert (found["closed_at"], found["due_cents"]) == (None, 9000)


def test_cancelling_reopens_a_closed_account(venue: Venue) -> None:
    venue.panel.ok("PUT", "/payment-settings", DEPOSIT)
    row = venue.book()
    pay(venue, row, 1000)
    venue.panel.ok("POST", f"/reservations/{row['id']}/account", {"closed": True})
    cancel(venue, row)
    assert account(venue, row)["due"] == "refund"


# Ao mesmo tempo ---------------------------------------------------------------------------


def test_simultaneous_payments_never_pass_the_total(venue: Venue) -> None:
    row = venue.book()
    url = f"/reservations/{row['id']}/payments"
    venue.panel.get("/payment-methods")
    answers = race([lambda: venue.panel.call("POST", url, money(4000)).status_code] * 8)
    assert Counter(answers) == {201: 2, 422: 6}
    assert account(venue, row)["paid_cents"] == 8000


def test_simultaneous_refunds_never_pass_what_came_in(venue: Venue) -> None:
    row = venue.book()
    pay(venue, row, 10000)
    url = f"/reservations/{row['id']}/refunds"
    answers = race([lambda: venue.panel.call("POST", url, money(10000)).status_code] * 6)
    assert Counter(answers) == {201: 1, 422: 5}


def test_double_tap_records_once(venue: Venue, world: World) -> None:
    row = venue.book()
    url = f"/api/v1/tenants/{venue.panel.arena.id}/reservations/{row['id']}/payments"
    headers = world.headers(venue.panel.email) | {"Idempotency-Key": str(uuid7())}

    def send(cents: int = 3000) -> Any:
        return world.client.post(url, headers=headers, json=money(cents))

    assert [item.status_code for item in race([send] * 5)] == [201] * 5
    assert account(venue, row)["paid_cents"] == 3000
    assert send(4000).json()["code"] == "idempotency_key_reused"
    # A mesma chave em outra pessoa é outra operação.
    other = world.headers(venue.as_role("finance").panel.email)
    headers = other | {"Idempotency-Key": headers["Idempotency-Key"]}
    assert send().status_code == 201
    assert account(venue, row)["paid_cents"] == 6000


# Quem pode --------------------------------------------------------------------------------


def test_who_receives_and_who_gives_back(venue: Venue) -> None:
    reception, finance = (venue.as_role(role).panel for role in ("reception", "finance"))
    row = venue.book()
    url = f"/reservations/{row['id']}"
    mine = reception.ok("POST", f"{url}/payments", money(2000))["entries"][0]
    theirs = finance.ok("POST", f"{url}/payments", money(3000))["entries"][1]
    denied = (403, "permission_denied")
    assert reception.error("POST", f"{url}/refunds", money(100))[:2] == denied
    assert reception.error("POST", f"{url}/account", {"closed": True})[:2] == denied
    period = f"from={TODAY}&to={TODAY}"
    for path in (f"?{period}", f"/totals?{period}", "/pending?due=receive", "/pending/totals"):
        assert reception.error("GET", f"/payments{path}")[:2] == denied

    seen = reception.get(f"{url}/payments")["entries"]
    assert [item["can_void"] for item in seen] == [True, False]
    void = {"reason": "Engano"}
    assert reception.error("POST", f"/payments/{theirs['id']}/void", void)[:2] == denied
    reception.ok("POST", f"/payments/{mine['id']}/void", void)
    back = finance.ok("POST", f"{url}/refunds", money(1000))["entries"][-1]
    assert reception.error("POST", f"/payments/{back['id']}/void", void)[:2] == denied
    finance.ok("POST", f"/payments/{back['id']}/void", void)


def test_module_off_closes_every_route(world: World) -> None:
    venue = create_venue(world)
    row = venue.book()
    off = (403, "module_disabled")
    assert venue.panel.error("GET", f"/reservations/{row['id']}/payments")[:2] == off
    assert venue.panel.error("POST", f"/reservations/{row['id']}/payments", money(1))[:2] == off
    assert venue.panel.error("GET", "/payments/pending/totals")[:2] == off


def test_database_keeps_the_values(venue: Venue, world: World) -> None:
    """Nem um erro de programação na API muda um lançamento já gravado."""
    row = venue.book()
    pay(venue, row, 1000)
    for sql in (
        "UPDATE payments SET amount_cents = 1", "UPDATE payments SET method = 'cash'",
        "UPDATE payments SET paid_on = paid_on - 1", "DELETE FROM payments",
    ):  # fmt: skip
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            transaction("api", tenant_id=venue.panel.arena.id) as db,
        ):
            db.execute(text(sql))


# Pendências e caixa -----------------------------------------------------------------------


def test_pending_lists_and_totals_agree(venue: Venue) -> None:
    venue.panel.ok("PUT", "/payment-settings", DEPOSIT)
    later, sooner = venue.book("18:00"), venue.book("09:00")
    old, recent = venue.book("11:00"), venue.book("13:00")
    gone = venue.book("15:00")
    paid = venue.book("20:00")
    pay(venue, paid, 10000)
    pay(venue, recent, 3000)
    pay(venue, gone, 5000)
    cancel(venue, gone)
    venue.shift(old["id"], hours=-5)
    venue.shift(recent["id"], hours=-2)

    assert pending(venue) == {"deposit": (2, 6000), "receive": (2, 17000), "refund": (1, 5000)}
    assert codes(venue, "deposit") == [sooner["code"], later["code"]]
    assert codes(venue, "receive") == [recent["code"], old["code"]]
    (back,) = venue.panel.get("/payments/pending?due=refund")["items"]
    assert (back["net_cents"], back["due_cents"], back["customer"]["name"]) == (
        5000, 5000, "Lia Prado",
    )  # fmt: skip

    for due, expected in (("deposit", [sooner, later]), ("receive", [recent, old])):
        seen, cursor = [], ""
        for _ in range(2):
            page = venue.panel.get(f"/payments/pending?due={due}&limit=1{cursor}")
            seen += [item["code"] for item in page["items"]]
            cursor = f"&cursor={page['next_cursor']}"
        assert seen == [row["code"] for row in expected]
        assert venue.panel.get(f"/payments/pending?due={due}&limit=1{cursor}")["items"] == []


def test_games_before_the_module_are_not_a_debt(world: World) -> None:
    venue = create_venue(world)
    before, touched = venue.book("10:00"), venue.book("12:00")
    for hours, row in ((-3, before), (-6, touched)):
        venue.shift(row["id"], hours=hours)
    venue.panel.ok("PUT", "/modules/finance", {"enabled": True})
    assert pending(venue) == {}
    # Quem registra parte do valor quer acompanhar o resto.
    assert pay(venue, touched, 4000)["due_cents"] == 6000
    # Desligar e ligar de novo recomeça a contagem.
    world.execute(
        "UPDATE tenant_modules SET updated_at = now() - interval '30 days' WHERE tenant_id = :t",
        t=venue.panel.arena.id,
    )
    assert pending(venue)["receive"] == (2, 16000)
    for enabled in (False, True):
        venue.panel.ok("PUT", "/modules/finance", {"enabled": enabled})
    assert pending(venue)["receive"] == (1, 6000)


def test_cash_of_a_period(venue: Venue) -> None:
    row, other = venue.book("10:00"), venue.book("12:00")
    day = str(TODAY - timedelta(days=3))
    pay(venue, row, 5000, paid_on=day, method="cash")
    pay(venue, row, 5000, method="credit_card")
    pay(venue, other, 8000)
    refund(venue, other, 1000, method="cash")
    wrong = pay(venue, other, 3000)["entries"][-1]
    venue.panel.ok("POST", f"/payments/{wrong['id']}/void", {"reason": "Repetido"})

    def cash(first: date, last: date) -> Any:
        return venue.panel.get(f"/payments/totals?from={first}&to={last}")

    week = cash(TODAY - timedelta(days=6), TODAY)
    assert (week["received_cents"], week["refunded_cents"], week["net_cents"]) == (
        18000, 1000, 17000,
    )  # fmt: skip
    # Na ordem em que a arena lista as formas.
    assert [(x["method"], x["received_cents"], x["refunded_cents"]) for x in week["methods"]] == [
        ("pix", 8000, 0), ("cash", 5000, 1000), ("credit_card", 5000, 0),
    ]  # fmt: skip
    assert cash(TODAY, TODAY)["received_cents"] == 13000

    url = f"/payments?from={TODAY - timedelta(days=6)}&to={TODAY}"
    items = venue.panel.get(url)["items"]
    assert [(x["kind"], x["amount_cents"], bool(x["voided_at"])) for x in items] == [
        ("payment", 3000, True), ("refund", 1000, False), ("payment", 8000, False),
        ("payment", 5000, False), ("payment", 5000, False),
    ]  # fmt: skip
    assert items[-1]["reservation_code"] == row["code"] and items[-1]["paid_on"] == day
    first = venue.panel.get(f"{url}&limit=4")
    last = venue.panel.get(f"{url}&limit=4&cursor={first['next_cursor']}")
    assert [*first["items"], *last["items"]] == items

    for period in (f"from={TODAY}&to={day}", "from=2020-01-01&to=2026-01-01"):
        assert list(venue.panel.error("GET", f"/payments?{period}")[2]) == ["to"]


def test_phone_only_for_who_sees_customers(venue: Venue, world: World) -> None:
    venue.panel.ok("PUT", "/modules/staff", {"enabled": True})
    role = {"name": "Contador", "permissions": ["finance.read"]}
    role_id = venue.panel.ok("POST", "/roles", role)["id"]
    world.execute(
        "UPDATE tenant_users m SET role_id = :r FROM users u"
        " WHERE u.id = m.user_id AND u.email = :e",
        r=role_id, e=venue.as_role("reception").panel.email,
    )  # fmt: skip
    row = venue.book()
    pay(venue, row, 1000)
    url = f"/payments?from={TODAY}&to={TODAY}"
    assert venue.panel.get(url)["items"][0]["customer"]["phone"] == "+5511987654321"
    assert venue.as_role("reception").panel.get(url)["items"][0]["customer"]["phone"] is None


# Cliente ----------------------------------------------------------------------------------


def test_history_says_what_moved(venue: Venue, world: World) -> None:
    row = venue.book()
    version = world.config_version(venue.panel.arena)
    entry = pay(venue, row, 9000)["entries"][0]
    venue.panel.ok("POST", f"/payments/{entry['id']}/void", {"reason": "Falou com a Lia"})
    found = [item for item in audited(world, row) if item[0].startswith("payment.")]
    who = {"customer_id": venue.customer, "code": row["code"]}
    assert found == [
        ("payment.recorded",
         who | {"amount_cents": 9000, "method": "pix", "paid_on": str(TODAY)}),
        ("payment.voided",
         who | {"amount_cents": 9000, "method": "pix", "kind": "payment"}),
    ]  # fmt: skip
    # Receber não muda a configuração da página.
    assert world.config_version(venue.panel.arena) == version


def test_anonymized_customer_leaves_no_reason(venue: Venue, world: World) -> None:
    row = venue.book()
    entry = pay(venue, row, 9000)["entries"][0]
    venue.panel.ok("POST", f"/payments/{entry['id']}/void", {"reason": "Lia pagou errado"})
    url = f"/customers/{venue.customer}"
    version = venue.panel.get(url)["version"]
    venue.panel.ok("POST", f"{url}/anonymize", {"version": version})
    (kept,) = account(venue, row)["entries"]
    assert (kept["void_reason"], kept["amount_cents"]) == (None, 9000) and kept["voided_at"]


def test_copy_of_the_data_brings_the_payments(venue: Venue) -> None:
    row = venue.book()
    pay(venue, row, 9000)
    refund(venue, row, 2000, method="cash")
    wrong = pay(venue, row, 1000)["entries"][-1]
    venue.panel.ok("POST", f"/payments/{wrong['id']}/void", {"reason": "Engano"})
    found = venue.panel.get(f"/customers/{venue.customer}/export")["reservations"][0]
    day = str(TODAY)
    assert found["payments"] == [
        {"kind": "payment", "method": "pix", "amount_cents": 9000, "paid_on": day},
        {"kind": "refund", "method": "cash", "amount_cents": 2000, "paid_on": day},
    ]
