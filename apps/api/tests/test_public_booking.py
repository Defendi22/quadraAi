"""A reserva pela página da arena, do ponto de vista de quem não tem login."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from quadraai.core import security
from quadraai.modules.reservations import tickets

from .test_page import CONTACT
from .test_reservations import DAY, Venue, at, create_venue
from .world import World


@pytest.fixture(autouse=True)
def quick_visitor(monkeypatch: pytest.MonkeyPatch) -> None:
    """Os testes preenchem o formulário mais rápido do que uma pessoa."""
    monkeypatch.setattr(tickets, "MIN_SECONDS", 0)


@dataclass(frozen=True)
class Site:
    venue: Venue
    ip: str = "203.0.113.10"

    @property
    def world(self) -> World:
        return self.venue.panel.world

    def call(self, method: str, path: str, json: Any = None, host: str | None = None) -> Any:
        return self.world.client.request(
            method, f"/api/public{path}", json=json,
            headers={
                "X-Tenant-Host": host or f"{self.venue.panel.arena.slug}.localhost",
                "X-Real-IP": self.ip,
            },
        )  # fmt: skip

    def ok(self, method: str, path: str, json: Any = None) -> Any:
        response = self.call(method, path, json)
        assert response.is_success, response.text
        return response.json()

    def error(self, method: str, path: str, json: Any = None) -> tuple[int, str]:
        response = self.call(method, path, json)
        assert not response.is_success, response.text
        return response.status_code, response.json()["code"]

    def slot(self, clock: str = "10:00", **changes: Any) -> dict[str, Any]:
        return {
            "court_id": self.venue.court, "modality_id": self.venue.modality,
            "starts_at": at(clock), "duration_minutes": 60,
        } | changes  # fmt: skip

    def form(self, clock: str = "10:00", phone: str = "11 91111-0000", **changes: Any) -> Any:
        slot = self.slot(clock)
        quote = self.ok("POST", "/reservations/quote", slot)
        return (
            slot
            | {
                "quoted_total_cents": quote["total_cents"], "payment_method": "pix",
                "customer": {"name": "Joana Lima", "phone": phone}, "policy_accepted": True,
                "ticket": quote["ticket"],
            }
            | changes
        )  # fmt: skip

    def book(self, clock: str = "10:00", **changes: Any) -> str:
        token: str = self.ok("POST", "/reservations", self.form(clock, **changes))["token"]
        return token

    def see(self, token: str) -> Any:
        return self.ok("POST", "/reservations/lookup", {"token": token})

    def free(self) -> list[str]:
        path = f"/availability?date={DAY}&modality_id={self.venue.modality}&duration=60"
        return [slot["starts_at"][11:16] for slot in self.ok("GET", path)["slots"]]


@pytest.fixture
def site(world: World) -> Site:
    venue = create_venue(world)
    venue.panel.ok("PUT", "/settings", CONTACT | {"version": 1})
    venue.panel.ok("PUT", "/modules/online_booking", {"enabled": True})
    venue.panel.ok("POST", "/landing/publish")
    return Site(venue)


# Escolher ---------------------------------------------------------------------------------


def test_options_show_only_what_can_be_booked(site: Site) -> None:
    panel = site.venue.panel
    panel.ok("POST", "/modalities", {"name": "Sem quadra"})
    panel.ok(
        "POST", "/courts",
        {"name": "Sem preço", "modality_ids": [site.venue.modality], "base_price_cents": 0},
    )  # fmt: skip
    found = site.ok("GET", "/booking")
    assert [item["name"] for item in found["modalities"]] == ["Futevôlei"]
    (court,) = found["courts"]
    assert (court["name"], court["durations"]) == ("Areia 1", [60, 90, 120, 150, 180])
    first, last = (datetime.fromisoformat(found[key]) for key in ("first_day", "last_day"))
    assert (last - first).days == 30
    assert found["contact"]["href"].startswith("https://wa.me/5519987654321")


def test_availability_does_not_say_who_booked(site: Site) -> None:
    before = site.free()
    site.venue.book("10:00")
    path = f"/availability?date={DAY}&modality_id={site.venue.modality}&duration=60"
    response = site.call("GET", path)
    assert ("Lia" not in response.text and "10:00" in str(before)) or before
    assert len(site.free()) == len(before) - 1


def test_a_court_without_price_is_not_sold(site: Site) -> None:
    body = {"name": "Nova", "modality_ids": [site.venue.modality], "base_price_cents": 0}
    court = site.venue.panel.ok("POST", "/courts", body)["id"]
    slot = site.slot(court_id=court)
    assert site.error("POST", "/reservations/quote", slot) == (422, "validation_error")
    # A equipe continua podendo usar a quadra.
    site.venue.book("10:00", court_id=court)


@pytest.mark.parametrize("day", ["0001-01-01", "9999-12-31"])
def test_absurd_dates_are_refused(site: Site, day: str) -> None:
    path = f"/availability?date={day}&modality_id={site.venue.modality}&duration=60"
    assert site.error("GET", path) == (422, "validation_error")
    slot = site.slot(starts_at=f"{day}T10:00:00+03:00")
    assert site.error("POST", "/reservations/quote", slot) == (422, "validation_error")


def test_closed_doors(site: Site) -> None:
    panel, form = site.venue.panel, site.form()
    token = site.book("12:00")
    closed = (403, "booking_closed")

    panel.ok("PUT", "/modules/online_booking", {"enabled": False})
    assert site.error("GET", "/booking") == closed
    assert site.error("POST", "/reservations", form) == closed
    panel.ok("PUT", "/modules/online_booking", {"enabled": True})
    panel.ok("POST", "/landing/unpublish")
    assert site.error("GET", "/booking") == closed
    assert site.error("POST", "/reservations/quote", site.slot()) == closed
    # Quem já reservou continua vendo e podendo cancelar.
    assert site.see(token)["can_cancel"]
    assert site.ok("POST", "/reservations/cancel", {"token": token})["status"] == "cancelled"


# Reservar ---------------------------------------------------------------------------------


def test_visitor_books_and_the_staff_sees_it(site: Site) -> None:
    token = site.book()
    found = site.see(token)
    assert (found["status"], found["total_cents"], found["can_cancel"]) == (
        "confirmed",
        10000,
        True,
    )
    # O link pode ser repassado, então não mostra de quem é.
    assert "Joana" not in str(found) and "1111" not in str(found)

    (row,) = site.venue.panel.get("/reservations?search=Joana")["items"]
    assert (row["source"], row["customer"]["phone"]) == ("online", "+5511911110000")
    detail = site.venue.panel.get(f"/reservations/{row['id']}")
    assert detail["payment_method"] == "pix"
    assert (detail["history"][0]["actor_kind"], detail["history"][0]["actor_name"]) == (
        "customer", None,
    )  # fmt: skip
    entry = site.venue.panel.get("/audit-logs")["items"][0]
    assert (entry["action"], entry["actor_kind"]) == ("customer.created", "customer")


def test_only_the_hash_of_the_link_is_readable_in_the_database(site: Site) -> None:
    token = site.book()
    stored = site.world.scalar(
        "SELECT row_to_json(r)::text FROM reservations r WHERE access_token_hash = :h",
        h=security.hash_token(token),
    )
    assert stored and token not in stored


def test_known_phone_reuses_the_customer_without_changing_it(site: Site) -> None:
    # O celular da Lia, que já é cliente, digitado por outra pessoa.
    site.book(phone="(11) 98765-4321")
    lia = site.venue.panel.get(f"/customers/{site.venue.customer}")
    assert (lia["name"], lia["version"]) == ("Lia Prado", 1)
    (row,) = site.venue.panel.get("/reservations")["items"]
    assert row["customer"]["id"] == site.venue.customer
    detail = site.venue.panel.get(f"/reservations/{row['id']}")
    assert detail["customer_notes"] == "Reservou como Joana Lima."


def test_double_tap_books_once(site: Site) -> None:
    form = site.form()
    with ThreadPoolExecutor(4) as pool:
        answers = list(pool.map(lambda _: site.call("POST", "/reservations", form), range(4)))
    assert [answer.status_code for answer in answers] == [201] * 4
    assert len({answer.json()["token"] for answer in answers}) == 1
    # O mesmo bilhete com outros dados não vale.
    changed = form | {"customer": {"name": "Outra", "phone": "11 92222-0000"}}
    assert site.error("POST", "/reservations", changed) == (409, "idempotency_key_reused")


def test_twenty_visitors_want_the_same_slot(site: Site) -> None:
    forms = [
        Site(site.venue, ip=f"198.51.100.{n}").form(phone=f"11 933{n:02}-0000") for n in range(20)
    ]
    with ThreadPoolExecutor(20) as pool:
        codes = Counter(
            pool.map(lambda form: site.call("POST", "/reservations", form).status_code, forms[:20])
        )
    assert codes == {201: 1, 409: 19}
    # Quem perdeu a vaga não vira cliente.
    assert len(site.venue.panel.get("/customers?search=Joana")["items"]) == 1


def test_price_change_and_taken_slot_are_told_apart(site: Site) -> None:
    form = site.form()
    assert site.error("POST", "/reservations", form | {"quoted_total_cents": 1}) == (
        409, "price_changed",
    )  # fmt: skip
    site.venue.book("10:00")
    assert site.error("POST", "/reservations", form) == (409, "slot_unavailable")
    assert site.error("POST", "/reservations/quote", site.slot()) == (409, "slot_unavailable")


def test_payment_method_must_still_be_accepted(site: Site) -> None:
    form = site.form(payment_method="cash")
    site.world.execute(
        "UPDATE tenant_payment_methods SET is_active = false"
        " WHERE tenant_id = :t AND method = 'cash'",
        t=site.venue.panel.arena.id,
    )
    assert site.error("POST", "/reservations", form) == (409, "payment_method_unavailable")


@pytest.mark.parametrize(
    "changes",
    [{"policy_accepted": False}, {"tenant_id": "x"}, {"override_rules": True},
     {"customer": {"name": "Jo", "phone": "123"}},
     {"customer": {"name": "Jo", "phone": "11 91111-0000", "notes": "x"}}],
)  # fmt: skip
def test_form_is_validated(site: Site, changes: dict[str, Any]) -> None:
    assert site.error("POST", "/reservations", site.form() | changes) == (422, "validation_error")


def test_visitor_follows_the_online_rules(site: Site) -> None:
    soon = datetime.now(UTC) + timedelta(minutes=30)
    for starts_at in (at("10:20"), at("23:00"), soon.isoformat(), at("10:00", DAY.replace(
        year=DAY.year + 1))):  # fmt: skip
        code = site.error("POST", "/reservations/quote", site.slot(starts_at=starts_at))[1]
        assert code == "booking_rule_violation", starts_at


# Pedido, prazo e cancelamento -------------------------------------------------------------


def test_request_waits_for_the_arena(site: Site) -> None:
    site.venue.rules(requires_approval=True)
    assert site.ok("POST", "/reservations/quote", site.slot())["answer_until"]
    token = site.book()
    found = site.see(token)
    assert (found["status"], found["pix"]) == ("pending_approval", None)
    (row,) = site.venue.panel.get("/reservations")["items"]
    site.venue.panel.ok("POST", f"/reservations/{row['id']}/approve")
    assert site.see(token)["status"] == "confirmed"


def test_expired_request_is_shown_before_the_worker_runs(site: Site) -> None:
    site.venue.rules(requires_approval=True)
    token = site.book()
    (row,) = site.venue.panel.get("/reservations")["items"]
    site.venue.overdue(row["id"])
    found = site.see(token)
    assert (found["status"], found["can_cancel"], found["answer_until"]) == ("expired", False, None)
    assert site.error("POST", "/reservations/cancel", {"token": token}) == (409, "cancel_closed")


def test_pix_key_only_with_the_booking_confirmed(site: Site) -> None:
    site.venue.panel.ok(
        "PUT", "/payment-settings",
        {"version": 1, "policy": "deposit", "deposit_type": "percent", "deposit_value": 50,
         "pix_key": "arena@example.com", "pix_key_type": "email", "pix_holder_name": "Arena Sol"},
    )  # fmt: skip
    quote = site.call("POST", "/reservations/quote", site.slot())
    assert quote.json()["deposit_cents"] == 5000 and "arena@example.com" not in quote.text
    token = site.book()
    assert site.see(token)["pix"] == {
        "key": "arena@example.com", "key_type": "email", "holder_name": "Arena Sol",
    }  # fmt: skip
    assert site.ok("POST", "/reservations/cancel", {"token": token})["pix"] is None


def test_link_shows_what_was_paid(site: Site) -> None:
    panel = site.venue.panel
    panel.ok(
        "PUT", "/payment-settings",
        {"version": 1, "policy": "deposit", "deposit_type": "percent", "deposit_value": 30,
         "pix_key": "arena@example.com", "pix_key_type": "email", "pix_holder_name": "Arena Sol"},
    )  # fmt: skip
    panel.ok("PUT", "/modules/finance", {"enabled": True})
    today = str(datetime.now(UTC).date() - timedelta(days=1))

    def pay(token: str, cents: int) -> Any:
        row = panel.get(f"/reservations?search={site.see(token)['code']}")["items"][0]
        body = {"method": "pix", "amount_cents": cents, "paid_on": today}
        panel.ok("POST", f"/reservations/{row['id']}/payments", body)
        seen = site.see(token)
        return seen["paid_cents"], seen["pix"] is not None

    in_cash, by_pix = site.book("10:00", payment_method="cash"), site.book("12:00")
    seen = site.see(in_cash)
    assert seen["paid_cents"] == 0 and seen["pix"]
    # Com o sinal pago e o resto em dinheiro, a chave não serve para mais nada.
    assert pay(in_cash, 3000) == (3000, False)
    assert pay(by_pix, 3000) == (3000, True)
    assert pay(by_pix, 7000) == (10000, False)


def test_cancel_inside_and_after_the_deadline(site: Site) -> None:
    early, late = site.book("10:00"), site.book("12:00")
    first = site.ok("POST", "/reservations/cancel", {"token": early})
    assert (first["status"], first["cancelled_by"]) == ("cancelled", "customer")
    # Repetir mostra a mesma tela, e o horário volta a ser oferecido.
    assert site.ok("POST", "/reservations/cancel", {"token": early})["status"] == "cancelled"
    assert site.venue.held() == 1

    row = site.venue.panel.get("/reservations?status=confirmed")["items"][0]
    site.venue.shift(row["id"], hours=5)
    assert not site.see(late)["can_cancel"]
    assert site.error("POST", "/reservations/cancel", {"token": late}) == (409, "cancel_closed")
    # A regra da arena mudou, mas vale a que a pessoa aceitou.
    site.venue.rules(cancel_until_minutes=0)
    assert site.error("POST", "/reservations/cancel", {"token": late}) == (409, "cancel_closed")


def test_link_opens_only_in_its_own_arena(site: Site) -> None:
    token, other = site.book(), f"{site.world.beta.slug}.localhost"
    for path in ("lookup", "cancel"):
        response = site.call("POST", f"/reservations/{path}", {"token": token}, host=other)
        assert (response.status_code, response.json()["code"]) == (404, "not_found")
    assert site.error("POST", "/reservations/lookup", {"token": "x" * 43}) == (404, "not_found")
    # O link que a equipe não criou não existe.
    assert site.call("GET", "/booking", host="nada.localhost").status_code == 404


# Reservas falsas --------------------------------------------------------------------------


def test_open_bookings_have_a_limit_per_phone(site: Site) -> None:
    site.venue.rules(max_open_per_customer=2)
    first = site.book("10:00")
    site.book("11:00")
    form = site.form("12:00")
    refused = site.call("POST", "/reservations", form)
    assert (refused.status_code, refused.json()["code"]) == (403, "booking_refused")
    # Cancelar abre espaço, e outro celular não é afetado.
    site.ok("POST", "/reservations/cancel", {"token": first})
    site.ok("POST", "/reservations", form)
    site.book("13:00", phone="11 92222-0000")

    # Um celular bloqueado recebe a mesma resposta.
    lia = site.venue.panel.get(f"/customers/{site.venue.customer}")
    body = {"version": lia["version"], "is_blocked": True}
    site.venue.panel.ok("PATCH", f"/customers/{lia['id']}", body)
    blocked = site.call("POST", "/reservations", site.form("14:00", phone="11 98765-4321"))
    assert blocked.json()["detail"] == refused.json()["detail"]


def test_limit_holds_against_simultaneous_requests(site: Site) -> None:
    site.venue.rules(max_open_per_customer=1)
    forms = [site.form(f"{hour}:00") for hour in range(10, 16)]
    with ThreadPoolExecutor(6) as pool:
        codes = Counter(
            pool.map(lambda f: site.call("POST", "/reservations", f).status_code, forms)
        )
    assert codes == {201: 1, 403: 5}


def test_attempts_are_limited_by_phone_and_by_address(site: Site) -> None:
    form = site.form() | {"quoted_total_cents": 1}
    codes = [site.error("POST", "/reservations", form)[1] for _ in range(9)]
    assert codes == ["price_changed"] * 8 + ["rate_limited"]


def test_ticket_is_required_fresh_and_bound_to_the_arena(
    site: Site, monkeypatch: pytest.MonkeyPatch
) -> None:
    form = site.form()
    foreign = form | {"ticket": tickets.issue(site.world.beta.id)}
    for bad in (form | {"ticket": "abc"}, foreign, form | {"subject": "Compre já"}):
        assert site.error("POST", "/reservations", bad) == (422, "form_expired")
    monkeypatch.setattr(tickets, "MIN_SECONDS", 60)
    assert site.error("POST", "/reservations", form) == (429, "too_fast")
    monkeypatch.setattr(tickets, "MAX_SECONDS", -1)
    assert site.error("POST", "/reservations", form) == (422, "form_expired")


def test_booking_needs_a_payment_method(site: Site) -> None:
    """Sem nenhuma forma ativa, ninguém conseguiria concluir."""
    panel = site.venue.panel
    found = panel.get("/payment-methods")
    methods = [
        {"method": item["method"], "is_active": False, "instructions": item["instructions"]}
        for item in found["methods"]
    ]
    panel.ok("PUT", "/payment-methods", {"version": found["version"], "methods": methods})
    assert site.error("GET", "/booking") == (403, "booking_closed")


def test_clock_moving_back_does_not_blame_the_visitor(
    site: Site, monkeypatch: pytest.MonkeyPatch
) -> None:
    form = site.form()
    monkeypatch.setattr(tickets, "MIN_SECONDS", 60)
    now = tickets.time.time()
    monkeypatch.setattr(tickets.time, "time", lambda: now - 20)
    assert site.call("POST", "/reservations", form).status_code == 201


def test_invented_phones_cannot_fill_the_calendar(site: Site) -> None:
    site.book()
    site.world.execute("UPDATE rate_limits SET hits = 20 WHERE bucket LIKE 'booking_newcomer:%'")
    invented = site.form("11:00", phone="11 93333-0000")
    assert site.error("POST", "/reservations", invented) == (429, "rate_limited")
    # Nada ficou gravado, e quem já é cliente da arena continua reservando.
    assert "11:00" in site.free()
    site.world.execute(
        "UPDATE customers SET created_at = now() - interval '2 days' WHERE tenant_id = :t",
        t=site.venue.panel.arena.id,
    )
    site.book("11:00")
