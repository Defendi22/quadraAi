"""Avisos no painel, e-mails de reserva e lembretes (PLAN.md, seção 12.7)."""

import re
import smtplib
import ssl
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

from quadraai.core import wording
from quadraai.core.logging import JsonFormatter
from quadraai.modules.notifications import email as mailer
from quadraai.modules.notifications import options, service, texts
from quadraai.modules.reservations import public, routines, tickets
from quadraai.modules.reservations import service as reservations
from quadraai.worker import runner

from .test_page import CONTACT
from .test_public_booking import Site
from .test_recurring import FIRST, Weekly
from .test_reservations import DAY, Venue, create_venue
from .world import World

ARENA_EMAIL = "contato@arenasol.example.com"
JOANA = "joana@example.com"
LIA = "lia@example.com"


@dataclass
class Mailbox:
    """O servidor de e-mail dos testes."""

    world: World
    sent: list[EmailMessage] = field(default_factory=list)
    refusal: Exception | None = None

    def drain(self) -> None:
        # Um relógio que volta alguns segundos deixaria o evento recém-criado "no futuro".
        fresh = (
            "UPDATE outbox_events SET available_at = now() - interval '1 hour' WHERE attempts = 0"
        )
        self.world.execute(fresh)
        while runner.process_batch():
            self.world.execute(fresh)

    def read(self) -> list[tuple[str, str]]:
        """Entrega o que está na fila e devolve (para quem, assunto) do que chegou agora."""
        self.sent.clear()
        self.drain()
        return [(mail["To"], mail["Subject"]) for mail in self.sent]

    def text(self, index: int = 0) -> str:
        body = self.sent[index].get_body(("plain",))
        assert body
        return str(body.get_content())

    def html(self, index: int = 0) -> str:
        body = self.sent[index].get_body(("html",))
        assert body
        return str(body.get_content())

    def retry(self) -> None:
        self.world.execute("UPDATE outbox_events SET available_at = now() WHERE status = 'pending'")


@pytest.fixture
def mailbox(world: World, monkeypatch: pytest.MonkeyPatch) -> Mailbox:
    box = Mailbox(world)

    class Smtp:
        def __init__(self, *_: Any, **__: Any) -> None: ...

        def __enter__(self) -> Smtp:
            return self

        def __exit__(self, *_: object) -> None: ...

        def starttls(self, *, context: ssl.SSLContext) -> None:
            assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED

        def login(self, *_: str) -> None: ...

        def send_message(self, mail: EmailMessage) -> None:
            if box.refusal:
                raise box.refusal
            box.sent.append(mail)

    monkeypatch.setattr(mailer.smtplib, "SMTP", Smtp)
    monkeypatch.setattr(tickets, "MIN_SECONDS", 0)
    return box


def prepare(world: World) -> Venue:
    """Uma arena que envia e-mails, com uma cliente que tem e-mail no cadastro."""
    venue = create_venue(world)
    panel = venue.panel
    panel.ok("PUT", "/settings", CONTACT | {"version": 1, "email": ARENA_EMAIL})
    panel.ok("PUT", "/modules/auto_notifications", {"enabled": True})
    panel.ok("PATCH", f"/customers/{venue.customer}", {"version": 1, "email": LIA})
    world.execute("DELETE FROM outbox_events")
    return venue


@pytest.fixture
def venue(world: World, mailbox: Mailbox) -> Venue:
    return prepare(world)


@pytest.fixture
def site(venue: Venue) -> Site:
    venue.panel.ok("PUT", "/modules/online_booking", {"enabled": True})
    venue.panel.ok("POST", "/landing/publish")
    return Site(venue)


@pytest.fixture
def fixed(venue: Venue) -> Weekly:
    venue.panel.ok("PUT", "/modules/recurring", {"enabled": True})
    return Weekly(venue)


def visitor(email: str | None = JOANA, phone: str = "11 91111-0000") -> dict[str, Any]:
    return {"customer": {"name": "Joana Lima", "phone": phone, "email": email}}


def choose(venue: Venue, key: str, **changes: Any) -> Any:
    return venue.panel.ok("PUT", f"/notification-settings/{key}", {"enabled": True} | changes)


def inbox(venue: Venue) -> list[str]:
    return [item["event"] for item in venue.panel.get("/notifications")["items"]]


def sent_to_customer(venue: Venue, reservation_id: str) -> list[tuple[str, str]]:
    found = venue.panel.get(f"/reservations/{reservation_id}/messages")
    return [(row["event"], row["status"]) for row in found["items"]]


def only(venue: Venue) -> Any:
    (row,) = venue.panel.get("/reservations")["items"]
    return venue.panel.get(f"/reservations/{row['id']}")


def remind() -> None:
    after = routines.START
    while following := service.queue_reminders(after):
        after = following


# Regras puras -----------------------------------------------------------------------------


def test_every_option_controls_some_email() -> None:
    used = {key for keys in options._KEYS.values() for key in keys.values()}
    assert used == set(options.OPTIONS)


@pytest.mark.parametrize(
    ("before", "after", "moved", "event"),
    [
        (None, "confirmed", False, "confirmed"),
        (None, "pending_approval", False, "requested"),
        ("pending_approval", "confirmed", False, "confirmed"),
        ("pending_approval", "expired", False, "expired"),
        ("confirmed", "confirmed", True, "rescheduled"),
        ("confirmed", "completed", False, None),
        ("confirmed", "no_show", False, None),
    ],
)
def test_event_of_each_change(before: str | None, after: str, moved: bool, event: Any) -> None:
    assert options.event_of(before, after, moved=moved) == event


def game(**changes: Any) -> texts.Game:
    start = datetime(2027, 1, 8, 18, tzinfo=UTC)
    values: dict[str, Any] = {
        "arena": "Arena Sol", "court": "Areia 1", "modality": "Futevôlei", "code": "ABC123",
        "starts_at": start, "ends_at": start + timedelta(hours=1), "total_cents": 10000,
        "deposit_cents": 0, "paid_cents": 0, "answer_until": None, "waiting": False,
        "cancelled_by_customer": False, "url": "https://arena.example.com/reserva?c=x",
    }  # fmt: skip
    return texts.Game(**values | changes)


def test_deposit_and_refund_are_mentioned_only_when_due() -> None:
    owing = texts.for_customer("confirmed", game(deposit_cents=3000, paid_cents=1000), None)
    assert "sinal de R$ 20,00" in owing.body[0].replace("\xa0", " ")
    settled = texts.for_customer("confirmed", game(deposit_cents=3000, paid_cents=3000), None)
    assert settled.body == ()
    paid = texts.for_customer("cancelled", game(paid_cents=3000), None)
    assert "R$ 30,00" in paid.body[1].replace("\xa0", " ")
    assert len(texts.for_customer("cancelled", game(), None).body) == 1


# Da reserva ao e-mail ---------------------------------------------------------------------


def test_staff_booking_writes_to_the_customer_only(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    subject = f"Reserva confirmada em Arena Sol: {DAY:%d/%m} às 10:00"
    assert mailbox.read() == [(LIA, subject)]
    (mail,) = mailbox.sent
    assert mail["From"].startswith("Arena Sol <")
    assert mail["Reply-To"] == ARENA_EMAIL
    assert mail["Auto-Submitted"] == "auto-generated"
    text = mailbox.text()
    assert row["code"] in text and "Areia 1, Futevôlei" in text and "R$" in text
    # Nada do que foi digitado sobre a pessoa vai no e-mail dela.
    assert "Lia" not in mail.as_string()
    # Quem marcou foi a própria equipe, então o painel não avisa.
    assert inbox(venue) == []
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "sent")]


def test_link_in_the_email_opens_the_reservation(site: Site, mailbox: Mailbox) -> None:
    row = site.venue.book()
    mailbox.read()
    match = re.search(r"https?://\S+/reserva\?c=(\S+)", mailbox.text())
    assert match
    assert site.see(match[1])["code"] == row["code"]
    assert f"?c={match[1]}" in mailbox.html()


def test_online_booking_tells_both_sides(site: Site, mailbox: Mailbox) -> None:
    site.book(**visitor())
    # O aviso de cada reserva pela página vem desligado para a equipe.
    assert [to for to, _ in mailbox.read()] == [JOANA]
    assert inbox(site.venue) == ["confirmed"]

    choose(site.venue, "staff_booked")
    site.book("12:00", **visitor())
    found = mailbox.read()
    assert sorted(to for to, _ in found) == [ARENA_EMAIL, JOANA]
    index = next(i for i, (to, _) in enumerate(found) if to == ARENA_EMAIL)
    assert "Joana Lima" in mailbox.text(index) and "(11) 91111-0000" in mailbox.text(index)
    assert "/reservas?reserva=" in mailbox.text(index)
    assert mailbox.sent[index]["Reply-To"] is None


def test_request_then_each_answer(site: Site, mailbox: Mailbox) -> None:
    venue = site.venue
    venue.rules(requires_approval=True)
    for clock in ("10:00", "12:00", "14:00"):
        site.book(clock, **visitor())
    subjects = [subject for _, subject in mailbox.read()]
    assert sum(subject.startswith("Pedido enviado para Arena Sol") for subject in subjects) == 3
    assert sum(subject.startswith("Pedido de reserva: Areia 1") for subject in subjects) == 3
    assert inbox(venue) == ["requested"] * 3

    late, refused, accepted = venue.panel.get("/reservations")["items"]
    venue.panel.ok("POST", f"/reservations/{accepted['id']}/approve")
    venue.panel.ok("POST", f"/reservations/{refused['id']}/reject", {})
    venue.overdue(late["id"])
    routines.settle_due()
    found = sorted(mailbox.read())
    assert [to for to, _ in found] == [JOANA] * 3
    assert [subject.split(" em ")[0] for _, subject in found] == [
        "Pedido recusado", "Pedido sem resposta", "Reserva confirmada",
    ]  # fmt: skip
    # Só o vencimento não foi decisão da equipe.
    assert inbox(venue) == ["expired"] + ["requested"] * 3


def test_customer_cancels_and_the_staff_is_told(site: Site, mailbox: Mailbox) -> None:
    token = site.book(**visitor())
    mailbox.read()
    site.ok("POST", "/reservations/cancel", {"token": token})
    found = mailbox.read()
    assert sorted(to for to, _ in found) == [ARENA_EMAIL, JOANA]
    index = next(i for i, (to, _) in enumerate(found) if to == JOANA)
    assert "Você cancelou esta reserva." in mailbox.text(index)
    assert inbox(site.venue) == ["cancelled", "confirmed"]


def test_staff_cancels_and_moves(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    mailbox.read()
    move = venue.slot("15:00") | {"version": 1}
    venue.panel.ok("POST", f"/reservations/{row['id']}/reschedule", move)
    ((to, subject),) = mailbox.read()
    assert to == LIA and subject.startswith("Novo horário") and subject.endswith("15:00")
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Motivo interno"})
    ((_, subject),) = mailbox.read()
    assert subject.startswith("Reserva cancelada")
    assert "Arena Sol cancelou" in mailbox.text()
    # O motivo é uma anotação da equipe.
    assert "interno" not in mailbox.sent[0].as_string()
    assert inbox(venue) == []


def test_attendance_is_not_news(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    mailbox.read()
    venue.shift(row["id"], hours=-3)
    venue.panel.ok("POST", f"/reservations/{row['id']}/no-show")
    assert mailbox.read() == []


def test_email_that_stopped_being_true_is_not_sent(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Engano"})
    # A confirmação ainda estava na fila quando a reserva foi cancelada.
    assert [subject.split(" em ")[0] for _, subject in mailbox.read()] == ["Reserva cancelada"]
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "skipped"), ("cancelled", "sent")]


def test_the_same_event_twice_tells_once(site: Site, mailbox: Mailbox, world: World) -> None:
    site.book(**visitor())
    event = world.scalar(
        "SELECT payload->>'change_id' FROM outbox_events WHERE type = 'reservation.changed'"
    )
    assert len(mailbox.read()) == 1
    world.execute(
        "INSERT INTO outbox_events (tenant_id, type, payload) VALUES"
        " (:t, 'reservation.changed', jsonb_build_object('change_id', CAST(:c AS text)))",
        t=site.venue.panel.arena.id, c=event,
    )  # fmt: skip
    assert mailbox.read() == []
    assert inbox(site.venue) == ["confirmed"]


def test_event_of_another_arena_finds_nothing(site: Site, mailbox: Mailbox, world: World) -> None:
    """O tenant vem da linha do evento, então um ID de outra arena não abre nada."""
    site.book(**visitor())
    world.execute("UPDATE outbox_events SET tenant_id = :t", t=world.beta.id)
    assert mailbox.read() == []
    assert inbox(site.venue) == []


def test_change_that_was_undone_tells_nobody(
    venue: Venue, mailbox: Mailbox, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = venue.book()
    mailbox.read()
    publish = reservations.outbox.publish

    def publish_and_fail(*args: Any, **options: Any) -> None:
        publish(*args, **options)
        raise reservations.slot_unavailable()

    monkeypatch.setattr(reservations.outbox, "publish", publish_and_fail)
    answer = venue.panel.call("POST", f"/reservations/{row['id']}/cancel", {"reason": "Chuva"})
    assert answer.status_code == 409
    assert world.scalar("SELECT status FROM reservations WHERE id = :id", id=row["id"]) == (
        "confirmed"
    )
    assert mailbox.read() == []
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "sent")]


# O que impede o envio ---------------------------------------------------------------------


def test_what_stops_the_emails(site: Site, mailbox: Mailbox) -> None:
    venue = site.venue
    panel, settings = venue.panel, "/notification-settings"
    assert panel.get(settings)["blocker"] is None
    assert panel.get(settings)["arena_email"] == ARENA_EMAIL
    assert site.ok("POST", "/reservations/quote", site.slot())["sends_email"]

    version = panel.get("/settings")["version"]
    panel.ok("PUT", "/settings", CONTACT | {"version": version})
    assert panel.get(settings)["blocker"] == "no_email"
    panel.ok("PUT", "/modules/auto_notifications", {"enabled": False})
    assert panel.get(settings)["blocker"] == "module_off"
    assert not site.ok("POST", "/reservations/quote", site.slot())["sends_email"]

    site.book(**visitor())
    assert mailbox.read() == []
    # O painel avisa de qualquer jeito. E um e-mail que não vai ser usado não é guardado.
    assert inbox(venue) == ["confirmed"]
    customer = panel.get(f"/customers/{only(venue)['customer']['id']}")
    assert customer["email"] is None


def test_turning_off_drops_what_was_waiting(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    runner.process_batch()
    venue.panel.ok("PUT", "/modules/auto_notifications", {"enabled": False})
    assert mailbox.read() == []
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "skipped")]


def test_staff_knows_whether_the_customer_will_be_told(fixed: Weekly) -> None:
    venue = fixed.venue
    panel = venue.panel
    weekly = f"/recurring/{fixed.start()['id']}/messages"
    single = f"/reservations/{venue.book()['id']}/messages"
    assert {"cancelled", "rejected", "rescheduled"} <= set(panel.get(single)["sends"])
    assert "recurring_ended" in panel.get(weekly)["sends"]
    choose(venue, "customer_cancelled", enabled=False)
    assert "cancelled" not in panel.get(single)["sends"]
    version = panel.get(f"/customers/{venue.customer}")["version"]
    panel.ok("PATCH", f"/customers/{venue.customer}", {"version": version, "email": None})
    assert panel.get(single)["sends"] == panel.get(weekly)["sends"] == []


def test_customer_without_email_gets_nothing(site: Site, mailbox: Mailbox) -> None:
    site.book(**visitor(None))
    assert mailbox.read() == []
    assert sent_to_customer(site.venue, only(site.venue)["id"]) == []


def test_failed_sending_is_retried(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    mailbox.refusal = ConnectionRefusedError("fora do ar")
    assert mailbox.read() == []
    # Uma queda do servidor não é culpa do endereço, e o envio vai ser repetido.
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "retrying")]
    mailbox.refusal = None
    mailbox.retry()
    assert len(mailbox.read()) == 1
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "sent")]


def test_long_outage_gives_up_only_after_a_day(
    venue: Venue, mailbox: Mailbox, world: World
) -> None:
    row = venue.book()
    mailbox.refusal = ConnectionRefusedError("fora do ar")
    mailbox.read()
    last = runner.PATIENCE["notification.email"]
    waits = (min(15 * 2**attempt, 3600) for attempt in range(1, last))
    assert sum(waits) > 20 * 3600
    world.execute("UPDATE outbox_events SET attempts = :n WHERE status = 'pending'", n=last - 1)
    mailbox.retry()
    runner.process_batch()
    assert sent_to_customer(venue, row["id"]) == [("confirmed", "failed")]
    assert world.scalar("SELECT count(*) FROM outbox_events WHERE status = 'dead'") == 1


def test_address_never_reaches_the_logs(
    venue: Venue, mailbox: Mailbox, caplog: pytest.LogCaptureFixture
) -> None:
    venue.book()
    mailbox.refusal = smtplib.SMTPRecipientsRefused({LIA: (450, b"try later")})
    mailbox.read()
    failures = [record for record in caplog.records if record.exc_info]
    assert failures
    for record in failures:
        assert LIA not in JsonFormatter().format(record)


def test_refused_address_warns_who_will_cancel(site: Site, mailbox: Mailbox) -> None:
    venue = site.venue
    site.book(**visitor("errado@example.com", "(11) 98765-4321"))
    row = only(venue)
    path = f"/reservations/{row['id']}/messages"
    assert venue.panel.get(path)["address"] == "errado@example.com"
    mailbox.refusal = smtplib.SMTPRecipientsRefused({"errado@example.com": (550, b"no")})
    mailbox.read()
    found = venue.panel.get(path)
    # O próximo vai para o e-mail do cadastro, mas a equipe é avisada de que o último não chegou.
    assert (found["refused"], found["address"]) == (True, LIA)
    mailbox.refusal = None
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Choveu"})
    assert [to for to, _ in mailbox.read()] == [LIA]
    assert venue.panel.get(path)["refused"] is False


def test_address_is_for_who_can_see_customers(venue: Venue, world: World) -> None:
    row = venue.book()
    world.execute(
        "DELETE FROM role_permissions WHERE role_id = :r AND permission_key = 'customers.read'",
        r=venue.panel.arena.roles["reception"],
    )
    panel = venue.as_role("reception").panel
    assert panel.get(f"/reservations/{row['id']}/messages")["address"] is None


def test_two_quick_moves_send_only_the_last(venue: Venue, mailbox: Mailbox) -> None:
    row = venue.book()
    mailbox.read()
    for version, clock in ((1, "15:00"), (2, "16:00")):
        move = venue.slot(clock) | {"version": version}
        venue.panel.ok("POST", f"/reservations/{row['id']}/reschedule", move)
    ((_, subject),) = mailbox.read()
    assert subject.endswith("16:00")


@pytest.mark.parametrize(("code", "again", "status"), [(550, 0, "refused"), (450, 1, "retrying")])
def test_refused_address_is_retried_only_when_temporary(
    venue: Venue, mailbox: Mailbox, world: World, code: int, again: int, status: str
) -> None:
    row = venue.book()
    mailbox.refusal = smtplib.SMTPRecipientsRefused({LIA: (code, b"no")})
    mailbox.read()
    assert sent_to_customer(venue, row["id"]) == [("confirmed", status)]
    assert world.scalar("SELECT count(*) FROM outbox_events WHERE status = 'pending'") == again


def test_address_is_not_copied_to_the_notices(venue: Venue, mailbox: Mailbox, world: World) -> None:
    venue.book()
    mailbox.read()
    for table in ("notifications", "outbox_events"):
        rows = world.scalar(f"SELECT string_agg(x::text, ' ') FROM {table} x")
        assert LIA not in rows and "Lia" not in rows, table


# O e-mail digitado na página --------------------------------------------------------------


def test_typed_email_never_changes_who_already_exists(
    site: Site, mailbox: Mailbox, world: World
) -> None:
    """Digitar o celular de outra pessoa não troca o e-mail dela."""
    venue = site.venue
    site.book(**visitor("intruso@example.com", "(11) 98765-4321"))
    assert venue.panel.get(f"/customers/{venue.customer}")["email"] == LIA
    assert [to for to, _ in mailbox.read()] == ["intruso@example.com"]
    found = venue.panel.get(f"/customers/{venue.customer}/export")
    assert found["reservations"][0]["contact_email"] == "intruso@example.com"

    version = venue.panel.get(f"/customers/{venue.customer}")["version"]
    row = only(venue)
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Engano"})
    venue.panel.ok("POST", f"/customers/{venue.customer}/anonymize", {"version": version})
    kept = "SELECT contact_email FROM reservations WHERE id = :id"
    assert world.scalar(kept, id=row["id"]) is None
    # O cancelamento ainda estava na fila, e já não há para quem enviar.
    assert mailbox.read() == []


def test_typed_email_is_only_for_that_reservation(site: Site, mailbox: Mailbox) -> None:
    """Quem usa o celular de outra pessoa não recebe as próximas reservas dela."""
    venue = site.venue
    site.book(**visitor(" Joana@Example.com "))
    assert [to.lower() for to, _ in mailbox.read()] == [JOANA]
    customer = only(venue)["customer"]["id"]
    assert venue.panel.get(f"/customers/{customer}")["email"] is None
    venue.book("15:00", customer_id=customer)
    assert mailbox.read() == []


def test_page_cannot_flood_one_address(site: Site) -> None:
    form = site.form(**visitor("vitima@example.com"))
    statuses = []
    for number in range(9):
        person = visitor("vitima@example.com", f"11 91111-00{number:02}")
        statuses.append(site.call("POST", "/reservations", form | person).status_code)
    assert statuses[-1] == 429
    assert 429 not in statuses[:8]


def test_limit_follows_the_mailbox_across_arenas(site: Site, monkeypatch: Any) -> None:
    """ana+1@ e ana+2@ são a mesma pessoa, e o limite do dia vale para todas as arenas."""
    hits: list[tuple[str, str]] = []
    real = public.rate_limit.hit

    def watch(scope: str, subject: str, **limits: int) -> None:
        hits.append((scope, subject))
        real(scope, subject, **limits)

    monkeypatch.setattr(public.rate_limit, "hit", watch)
    site.book(**visitor("Ana.Sa+1@example.com"))
    found = dict(hits)
    assert found["booking_email_day"] == "ana.sa@example.com"
    assert found["booking_email"].endswith(":ana.sa@example.com")


def test_bad_email_points_to_the_field(site: Site) -> None:
    response = site.call("POST", "/reservations", site.form(**visitor("sem-arroba")))
    assert response.status_code == 422
    assert list(response.json()["fields"]) == ["customer.email"]


# Lembrete ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class Clock:
    venue: Venue

    def near(self, reservation_id: str, hours: int, days_ago: int = 5) -> None:
        """Uma reserva feita há dias para um jogo daqui a tantas horas."""
        self.venue.shift(reservation_id, hours)
        self.venue.panel.world.execute(
            "UPDATE reservation_status_history SET created_at = now() - make_interval(days => :d)"
            " WHERE reservation_id = :id",
            id=reservation_id, d=days_ago,
        )  # fmt: skip
        self.venue.panel.world.execute(
            "UPDATE notifications SET created_at = now() - make_interval(days => :d)"
            " WHERE reservation_id = :id AND event <> 'reminder'",
            id=reservation_id, d=days_ago,
        )  # fmt: skip


@pytest.fixture
def clock(venue: Venue) -> Clock:
    return Clock(venue)


def test_reminder_goes_once_when_the_time_comes(
    venue: Venue, clock: Clock, mailbox: Mailbox
) -> None:
    row = venue.book()
    mailbox.read()
    clock.near(row["id"], hours=30)
    remind()
    assert mailbox.read() == []

    clock.near(row["id"], hours=20)
    remind()
    remind()
    ((to, subject),) = mailbox.read()
    assert to == LIA and subject.startswith("Lembrete: seu jogo em Arena Sol")
    remind()
    assert mailbox.read() == []


def test_reminder_follows_the_choice_of_the_arena(
    venue: Venue, clock: Clock, mailbox: Mailbox
) -> None:
    row = venue.book()
    mailbox.read()
    clock.near(row["id"], hours=4)
    choose(venue, "customer_reminder", hours_before=3)
    remind()
    assert mailbox.read() == []
    choose(venue, "customer_reminder", hours_before=6, note="Chegue <b>10 minutos</b> antes.")
    remind()
    assert len(mailbox.read()) == 1
    assert "Recado de Arena Sol: Chegue <b>10 minutos</b> antes." in mailbox.text()
    assert "<b>10 minutos</b>" not in mailbox.html()


@pytest.mark.parametrize("stop", ["off", "module", "cancelled", "late", "no_email"])
def test_no_reminder(venue: Venue, clock: Clock, mailbox: Mailbox, stop: str) -> None:
    row = venue.book()
    mailbox.read()
    # Quem reservou há pouco acabou de receber a confirmação.
    clock.near(row["id"], hours=10, days_ago=0 if stop == "late" else 5)
    match stop:
        case "off":
            choose(venue, "customer_reminder", enabled=False)
        case "module":
            venue.panel.ok("PUT", "/modules/auto_notifications", {"enabled": False})
        case "cancelled":
            venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Choveu"})
            mailbox.read()
        case "no_email":
            version = venue.panel.get("/settings")["version"]
            venue.panel.ok("PUT", "/settings", CONTACT | {"version": version})
    remind()
    assert mailbox.read() == []


@pytest.mark.parametrize(("told", "reminders"), [(True, 0), (False, 1)])
def test_reminder_reaches_who_was_not_told_of_the_change(
    venue: Venue, clock: Clock, mailbox: Mailbox, world: World, told: bool, reminders: int
) -> None:
    """Com o e-mail de novo horário desligado, só o lembrete conta que o jogo mudou."""
    choose(venue, "customer_rescheduled", enabled=told)
    row = venue.book()
    mailbox.read()
    move = venue.slot("15:00") | {"version": 1}
    venue.panel.ok("POST", f"/reservations/{row['id']}/reschedule", move)
    mailbox.read()
    venue.shift(row["id"], hours=10)
    remind()
    # Logo depois da mudança ainda não dá para saber se um aviso está a caminho.
    assert mailbox.read() == []
    for table, age in (
        ("reservation_status_history", "1 h"),
        ("notifications", "59 min 59 s"),
        # A confirmação é de antes da mudança.
        ("confirmed", "1 min"),
    ):
        where = "AND event = 'confirmed'" if table == "confirmed" else ""
        name = "notifications" if where else table
        world.execute(
            f"UPDATE {name} SET created_at = created_at - interval '{age}'"
            f" WHERE reservation_id = :id {where}",
            id=row["id"],
        )
    remind()
    mailbox.read()
    sent = [event for event, _ in sent_to_customer(venue, row["id"])]
    assert sent.count("reminder") == reminders


def test_late_reminder_is_dropped(venue: Venue, clock: Clock, mailbox: Mailbox) -> None:
    row = venue.book()
    mailbox.read()
    clock.near(row["id"], hours=2)
    remind()
    world = venue.panel.world
    # O servidor de e-mail só voltou com o jogo em andamento.
    started = world.scalar(
        "UPDATE reservations SET starts_at = now() - interval '5 min',"
        " ends_at = now() + interval '55 min' WHERE id = :id"
        " RETURNING extract(epoch FROM starts_at)::bigint",
        id=row["id"],
    )
    world.execute(
        "UPDATE notifications SET dedupe_key = :k"
        " WHERE event = 'reminder' AND reservation_id = :id",
        id=row["id"],
        k=f"reminder:{row['id']}:{started}",
    )
    assert mailbox.read() == []
    assert sent_to_customer(venue, row["id"])[-1] == ("reminder", "skipped")


def test_new_time_brings_a_new_reminder(venue: Venue, clock: Clock, mailbox: Mailbox) -> None:
    row = venue.book()
    mailbox.read()
    clock.near(row["id"], hours=20)
    remind()
    # Mudou de horário antes de o primeiro lembrete sair: ele já não diz a verdade.
    clock.near(row["id"], hours=22)
    assert mailbox.read() == []
    remind()
    assert len(mailbox.read()) == 1
    assert sent_to_customer(venue, row["id"])[1:] == [("reminder", "skipped"), ("reminder", "sent")]


# Opções -----------------------------------------------------------------------------------


def test_options_start_ready_and_changes_are_recorded(venue: Venue) -> None:
    found = {item["key"]: item for item in venue.panel.get("/notification-settings")["options"]}
    assert set(found) == set(options.OPTIONS)
    assert [key for key, item in found.items() if not item["enabled"]] == ["staff_booked"]
    assert found["customer_confirmed"]["locked"]
    assert found["customer_reminder"]["hours_before"] == 24

    saved = choose(venue, "customer_reminder", hours_before=3, note="Leve água")
    after = {item["key"]: item for item in saved["options"]}["customer_reminder"]
    assert (after["hours_before"], after["note"]) == (3, "Leve água")
    (entry, *_) = venue.panel.get("/audit-logs")["items"]
    assert entry["action"] == "notification.updated"
    assert entry["changes"]["hours_before"] == [24, 3]
    # Salvar de novo sem mudar nada não enche o histórico.
    choose(venue, "customer_reminder", hours_before=3, note="Leve água")
    assert venue.panel.get("/audit-logs")["items"][0]["id"] == entry["id"]


@pytest.mark.parametrize(
    ("key", "body", "field_name"),
    [
        ("customer_confirmed", {"enabled": False}, "enabled"),
        ("customer_cancelled", {"enabled": True, "hours_before": 3}, "hours_before"),
        ("customer_reminder", {"enabled": True, "hours_before": 73}, "hours_before"),
        ("customer_reminder", {"enabled": True, "hours_before": 0}, "hours_before"),
        ("staff_requested", {"enabled": True, "note": "Oi, equipe"}, "note"),
        ("customer_confirmed", {"enabled": True, "note": "x" * 301}, "note"),
    ],
)
def test_invalid_options(venue: Venue, key: str, body: Any, field_name: str) -> None:
    status, code, fields = venue.panel.error("PUT", f"/notification-settings/{key}", body)
    assert (status, code, list(fields)) == (422, "validation_error", [field_name])


def test_unknown_option_is_refused(venue: Venue) -> None:
    assert venue.panel.error("PUT", "/notification-settings/outra", {"enabled": True})[0] == 422


def test_turned_off_email_does_not_go(venue: Venue, mailbox: Mailbox) -> None:
    choose(venue, "customer_cancelled", enabled=False)
    row = venue.book()
    venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Choveu"})
    assert mailbox.read() == []


# Painel -----------------------------------------------------------------------------------


def test_each_person_reads_their_own_notices(site: Site, mailbox: Mailbox, world: World) -> None:
    venue = site.venue
    desk = venue.as_role("reception")
    world.execute(
        "DELETE FROM role_permissions WHERE role_id = :r AND permission_key = 'reservations.read'",
        r=venue.panel.arena.roles["finance"],
    )
    money = venue.as_role("finance")
    for clock_text in ("10:00", "12:00"):
        site.book(clock_text, **visitor())
    mailbox.drain()
    for person in (venue, desk):
        assert person.panel.get("/notifications/unread") == {"unread": 2}
    assert money.panel.error("GET", "/notifications")[0] == 403
    told = world.scalar(
        "SELECT count(DISTINCT user_id) FROM notifications WHERE tenant_id = :t",
        t=venue.panel.arena.id,
    )
    assert told == 2

    newest, oldest = venue.panel.get("/notifications")["items"]
    assert (newest["customer_name"], newest["court_name"], newest["read"]) == (
        "Joana Lima", "Areia 1", False,
    )  # fmt: skip
    # Um aviso que chegou enquanto a lista estava aberta continua novo.
    assert venue.panel.ok("POST", "/notifications/read", {"until": oldest["id"]}) == {"unread": 1}
    assert [item["read"] for item in venue.panel.get("/notifications")["items"]] == [False, True]
    assert desk.panel.get("/notifications/unread") == {"unread": 2}

    page = venue.panel.get("/notifications?limit=1")
    assert [item["id"] for item in page["items"]] == [newest["id"]]
    rest = venue.panel.get(f"/notifications?limit=5&cursor={page['next_cursor']}")
    assert [item["id"] for item in rest["items"]] == [oldest["id"]]
    assert rest["next_cursor"] is None


def test_old_notices_are_erased(site: Site, mailbox: Mailbox, world: World) -> None:
    for clock_text in ("10:00", "12:00"):
        site.book(clock_text, **visitor(None))
    mailbox.drain()
    world.execute(
        "UPDATE notifications SET created_at = now() - interval '181 days' WHERE id ="
        " (SELECT min(id::text)::uuid FROM notifications WHERE tenant_id = :t)",
        t=site.venue.panel.arena.id,
    )
    service.clean_up()
    assert len(inbox(site.venue)) == 1


# Horário fixo -----------------------------------------------------------------------------


def test_weekly_game_sends_one_email_for_all(fixed: Weekly, mailbox: Mailbox) -> None:
    row = fixed.start()
    ((to, subject),) = mailbox.read()
    assert (to, subject) == (LIA, "Horário fixo marcado em Arena Sol")
    assert "Toda semana" in mailbox.text() and "das 19:00 às 20:00" in mailbox.text()
    fixed.end(row["id"])
    ((_, subject),) = mailbox.read()
    assert subject == "Horário fixo encerrado em Arena Sol"
    assert "próximos jogos foram cancelados" in mailbox.text()
    assert inbox(fixed.venue) == []


def close_court(venue: Venue) -> None:
    body = {"version": 1, "status": "maintenance"}
    venue.panel.ok("PATCH", f"/courts/{venue.court}", body)


def test_skipped_week_warns_the_staff(fixed: Weekly, mailbox: Mailbox) -> None:
    row = fixed.start()
    mailbox.read()
    fixed.later(row["id"], 1)
    close_court(fixed.venue)
    fixed.renew()
    ((to, subject),) = mailbox.read()
    assert to == ARENA_EMAIL and subject.startswith("Horário fixo sem jogo: Areia 1, ")
    assert "Lia Prado" in mailbox.text() and "/reservas/fixos" in mailbox.text()
    (notice,) = fixed.venue.panel.get("/notifications")["items"]
    assert (notice["event"], notice["recurring_id"], notice["starts_at"]) == (
        "recurring_skipped", row["id"], None,
    )  # fmt: skip


def test_skip_already_solved_is_not_emailed(fixed: Weekly, mailbox: Mailbox) -> None:
    row = fixed.start()
    mailbox.read()
    fixed.later(row["id"], 1)
    close_court(fixed.venue)
    fixed.renew()
    dates = [item["date"] for item in fixed.get(row["id"])["skipped"]]
    fixed.venue.panel.ok("POST", f"/recurring/{row['id']}/skips/seen", {"dates": dates})
    assert mailbox.read() == []


def test_first_game_in_the_email_is_a_real_one(fixed: Weekly, mailbox: Mailbox) -> None:
    first, second = FIRST, FIRST + timedelta(days=7)
    fixed.start(skip=[first.isoformat()])
    mailbox.read()
    assert f"O primeiro jogo é {wording.long_day(second)}." in mailbox.text()
    assert f"Não vai ter jogo em: {first:%d/%m}." in mailbox.text()


def test_weekly_game_ended_at_once_is_not_announced(fixed: Weekly, mailbox: Mailbox) -> None:
    row = fixed.start()
    fixed.venue.panel.ok("POST", f"/recurring/{row['id']}/end", {"ends_on": None})
    ((_, subject),) = mailbox.read()
    assert subject.startswith("Horário fixo encerrado")


# WhatsApp ---------------------------------------------------------------------------------


def _message(url: str) -> str:
    return parse_qs(urlsplit(url).query)["text"][0]


def test_whatsapp_message_is_ready(site: Site, mailbox: Mailbox) -> None:
    row = only_after(site.venue, lambda: site.venue.book())
    assert row["whatsapp_url"].startswith("https://wa.me/5511987654321?")
    text = _message(row["whatsapp_url"])
    assert text.startswith("Olá, Lia! Aqui é da Arena Sol. A sua reserva está confirmada.")
    match = re.search(r"/reserva\?c=(\S+)", text)
    assert match and site.see(match[1])["code"] == row["code"]

    site.venue.panel.ok("POST", f"/reservations/{row['id']}/cancel", {"reason": "Choveu"})
    text = _message(only(site.venue)["whatsapp_url"])
    assert "foi cancelada" in text and "/reserva?c=" not in text


def only_after(venue: Venue, action: Callable[[], Any]) -> Any:
    action()
    return only(venue)


@pytest.mark.parametrize("phone", [None, "(11) 3333-4444"])
def test_no_whatsapp_without_a_mobile(venue: Venue, phone: str | None) -> None:
    body = {"name": "Rui Alves", "phone": phone}
    customer = venue.panel.ok("POST", "/customers", body)["id"]
    row = only_after(venue, lambda: venue.book(customer_id=customer))
    assert row["whatsapp_url"] is None


def test_whatsapp_is_for_who_can_see_customers(venue: Venue, world: World) -> None:
    row = venue.book()
    world.execute(
        "DELETE FROM role_permissions WHERE role_id = :r AND permission_key = 'customers.read'",
        r=venue.panel.arena.roles["reception"],
    )
    found = venue.as_role("reception").panel.get(f"/reservations/{row['id']}")
    assert found["whatsapp_url"] is None


def test_link_is_for_who_can_change_the_reservation(venue: Venue) -> None:
    """O link cancela a reserva. Quem só cuida do caixa escreve ao cliente sem ele."""
    row = venue.book()
    found = venue.as_role("finance").panel.get(f"/reservations/{row['id']}")
    assert found["actions"] == []
    text = _message(found["whatsapp_url"])
    assert "está confirmada" in text and "/reserva" not in text
