"""Quem é avisado de quê (PLAN.md, seção 12.7).

A reserva só publica que mudou. Aqui, no worker, cada mudança vira linhas em notifications, e cada
e-mail vira um evento próprio, com as próprias tentativas. O envio acontece fora de transações.
"""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID, uuid7
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, Row, and_, func, select, text, update
from sqlalchemy.dialects.postgresql import insert

from quadraai.core import outbox
from quadraai.core.config import get_settings
from quadraai.core.db import transaction
from quadraai.core.errors import invalid
from quadraai.core.logging import logger
from quadraai.core.scope import Scope
from quadraai.modules.catalog.models import Court
from quadraai.modules.customers.models import Customer
from quadraai.modules.finance import payments
from quadraai.modules.identity import service as identity
from quadraai.modules.notifications import email, options, texts
from quadraai.modules.notifications.models import Notification, NotificationSetting
from quadraai.modules.notifications.options import Event, Key, Option, Recipient
from quadraai.modules.notifications.schemas import Blocker, Outcome, UpdateOptionInput
from quadraai.modules.reservations import messages, recurring, service
from quadraai.modules.reservations.models import RecurringReservation, Reservation
from quadraai.modules.reservations.recurrence import game
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.settings import entitlements, validators
from quadraai.modules.settings import service as settings
from quadraai.modules.settings.changes import diff, lock_tenant, record

MODULE = "auto_notifications"
# Quem vê as reservas recebe os avisos do painel.
READER = "reservations.read"
BATCH = 100
REFUSED = "recipient_refused"


# Opções -----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Choice:
    """Uma opção com o que a arena escolheu."""

    option: Option
    enabled: bool
    hours_before: int | None
    note: str | None


def choices(scope: Scope) -> dict[Key, Choice]:
    saved = {
        row.key: row
        for row in scope.db.scalars(
            select(NotificationSetting)
            .where(NotificationSetting.tenant_id == scope.tenant_id)
            .execution_options(populate_existing=True)
        )
    }
    found = {}
    for key, option in options.OPTIONS.items():
        row = saved.get(key)
        found[key] = Choice(
            option,
            enabled=option.locked or (row.enabled if row else option.enabled),
            hours_before=(row and row.hours_before) or option.hours_before,
            note=row.note if row else None,
        )
    return found


def blocker(scope: Scope) -> Blocker | None:
    state = entitlements.module_states(scope.db, scope.tenant_id)[MODULE]
    if not state.available:
        return "not_in_plan"
    if not state.effective:
        return "module_off"
    return None if state.operational else "no_email"


def update_option(scope: Scope, key: Key, data: UpdateOptionInput) -> None:
    option = options.OPTIONS[key]
    if option.locked and not data.enabled:
        raise invalid(enabled="A confirmação não pode ser desligada.")
    if data.hours_before and not option.hours_before:
        raise invalid(hours_before="Só o lembrete tem antecedência.")
    if data.note and not option.accepts_note:
        raise invalid(note="Este e-mail não aceita recado.")
    lock_tenant(scope)
    before = choices(scope)[key]
    values = {
        "enabled": data.enabled,
        "hours_before": data.hours_before or option.hours_before,
        "note": data.note,
    }
    changes = diff({name: getattr(before, name) for name in values}, values)
    if not changes:
        return
    scope.db.execute(
        insert(NotificationSetting)
        .values(tenant_id=scope.tenant_id, key=key, **values)
        .on_conflict_do_update(
            index_elements=["tenant_id", "key"], set_=values | {"updated_at": func.now()}
        )
    )
    record(scope, "notification.updated", "notification", changes={"key": key} | changes)


# Criação ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Subject:
    """A reserva ou o horário fixo de que se fala."""

    reservation_id: UUID | None = None
    recurring_id: UUID | None = None


def on_reservation_changed(tenant_id: UUID, change_id: UUID) -> None:
    with transaction("worker", tenant_id=tenant_id) as db:
        scope = Scope(db, tenant_id, None)
        change = service.get_change(scope, change_id)
        if change is None:
            return
        event = options.event_of(
            change.from_status, change.to_status, moved=change.previous_period is not None
        )
        if event is None:
            return
        view = service.get(scope, change.reservation_id)
        _announce(
            scope, event, str(change_id), Subject(reservation_id=change.reservation_id),
            address=_address(scope, view), by_staff=change.actor_kind == "staff",
        )  # fmt: skip


def on_recurring_changed(tenant_id: UUID, recurring_id: UUID, event: Event, change: str) -> None:
    with transaction("worker", tenant_id=tenant_id) as db:
        scope = Scope(db, tenant_id, None)
        customer = recurring.get(scope, recurring_id).item.view[3]
        _announce(
            scope, event, change, Subject(recurring_id=recurring_id),
            address=customer.email, by_staff=event != "recurring_skipped",
        )  # fmt: skip


def _address(scope: Scope, view: service.ReservationView) -> str | None:
    """O e-mail digitado para esta reserva. Se ele foi recusado, o do cadastro."""
    row, _, _, customer = view
    if row.contact_email and customer.email:
        refused = scope.db.scalar(
            select(Notification.id)
            .where(
                *_to_customer(scope, Notification.reservation_id == row.id),
                Notification.error == REFUSED,
            )
            .limit(1)
        )
        return customer.email if refused else row.contact_email
    return row.contact_email or customer.email


def _to_customer(scope: Scope, subject: ColumnElement[bool]) -> list[ColumnElement[bool]]:
    return [
        Notification.tenant_id == scope.tenant_id,
        subject,
        Notification.channel == "email",
        Notification.recipient == "customer",
    ]


def _announce(
    scope: Scope,
    event: Event,
    occasion: str,
    subject: Subject,
    *,
    address: str | None,
    by_staff: bool,
) -> None:
    """Uma linha por destinatário. Repetir o mesmo acontecimento não cria nada."""
    if not by_staff:
        # O que a própria equipe fez não é novidade para ela.
        for user_id in identity.holders_of(scope, READER):
            _add(scope, event, f"{occasion}:panel:{user_id}", subject, "staff", user_id=user_id)
    if blocker(scope):
        return
    chosen = choices(scope)
    if address and _wants(chosen, "customer", event):
        _queue_email(scope, event, f"{occasion}:customer", subject, "customer")
    if not by_staff and _wants(chosen, "staff", event):
        _queue_email(scope, event, f"{occasion}:staff", subject, "staff")


def _wants(chosen: dict[Key, Choice], recipient: Recipient, event: Event) -> bool:
    key = options.key_for(recipient, event)
    return key is not None and chosen[key].enabled


def _add(
    scope: Scope,
    event: Event,
    dedupe_key: str,
    subject: Subject,
    recipient: Recipient,
    *,
    user_id: UUID | None = None,
) -> UUID | None:
    created: UUID | None = scope.db.scalar(
        insert(Notification)
        .values(
            id=uuid7(),
            tenant_id=scope.tenant_id,
            event=event,
            channel="panel" if user_id else "email",
            recipient=recipient,
            user_id=user_id,
            reservation_id=subject.reservation_id,
            recurring_id=subject.recurring_id,
            status="sent" if user_id else "queued",
            dedupe_key=dedupe_key,
        )
        .on_conflict_do_nothing(index_elements=["tenant_id", "dedupe_key"])
        .returning(Notification.id)
    )
    return created


def _queue_email(
    scope: Scope, event: Event, dedupe_key: str, subject: Subject, recipient: Recipient
) -> None:
    if created := _add(scope, event, dedupe_key, subject, recipient):
        outbox.publish(
            scope.db, "notification.email", {"notification_id": str(created)},
            tenant_id=scope.tenant_id,
        )  # fmt: skip


def _reminder_key(row: Reservation) -> str:
    """Muda com o horário: um jogo reagendado ganha um lembrete novo. due_reminders repete isto."""
    return f"reminder:{row.id}:{int(row.starts_at.timestamp())}"


def queue_reminders(after: UUID) -> UUID | None:
    """Separa um lote de lembretes. Devolve de onde continuar, ou nulo no fim da lista."""
    with transaction("worker") as db:
        rows = db.execute(
            text("SELECT * FROM due_reminders(:hours, :after, :n)"),
            {"hours": options.REMINDER_HOURS, "after": after, "n": BATCH},
        ).all()
    for tenant_id, reservation_id in rows:
        try:
            with transaction("worker", tenant_id=tenant_id) as db:
                scope = Scope(db, tenant_id, None)
                # A função só olha se o módulo está ligado. Plano e e-mail da arena são aqui.
                if blocker(scope):
                    continue
                row = service.get(scope, reservation_id)[0]
                subject = Subject(reservation_id=reservation_id)
                _queue_email(scope, "reminder", _reminder_key(row), subject, "customer")
        except Exception as error:
            logger.error(
                "reminder_failed",
                extra={"tenant_id": tenant_id, "reservation_id": reservation_id},
                exc_info=error,
            )
    return rows[-1].reservation_id if len(rows) == BATCH else None


def clean_up() -> None:
    with transaction("worker") as db:
        db.execute(text("SELECT purge_notifications()"))


# Envio ------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Envelope:
    to: str
    message: email.Message
    brand: email.Brand | None
    reply_to: str | None


def deliver(tenant_id: UUID, notification_id: UUID) -> None:
    """Escreve e envia um e-mail. Uma falha volta para a fila, e um endereço recusado não."""
    with transaction("worker", tenant_id=tenant_id) as db:
        scope = Scope(db, tenant_id, None)
        row = db.scalars(
            select(Notification).where(
                Notification.tenant_id == tenant_id, Notification.id == notification_id
            )
        ).one_or_none()
        if row is None or row.status != "queued":
            return
        envelope = None if blocker(scope) else _write(scope, row)
        if envelope is None:
            row.status = "skipped"
            return
    try:
        email.send(
            envelope.to, envelope.message, brand=envelope.brand, reply_to=envelope.reply_to,
            message_id=str(notification_id),
        )  # fmt: skip
    except email.SendError as error:
        if error.refused:
            _finish(tenant_id, notification_id, "failed", REFUSED)
            return
        _finish(tenant_id, notification_id, "queued", str(error))
        raise
    else:
        _finish(tenant_id, notification_id, "sent", None)


def give_up(tenant_id: UUID, notification_id: UUID) -> None:
    """As tentativas acabaram. A reserva passa a mostrar que o e-mail não saiu."""
    with transaction("worker", tenant_id=tenant_id) as db:
        db.execute(
            update(Notification)
            .where(
                Notification.tenant_id == tenant_id,
                Notification.id == notification_id,
                Notification.status == "queued",
            )
            .values(status="failed")
        )


def _finish(tenant_id: UUID, notification_id: UUID, status: str, error: str | None) -> None:
    with transaction("worker", tenant_id=tenant_id) as db:
        db.execute(
            update(Notification)
            .where(Notification.tenant_id == tenant_id, Notification.id == notification_id)
            .values(
                status=status, error=error, sent_at=func.now() if status == "sent" else None
            )
        )  # fmt: skip


def _write(scope: Scope, row: Notification) -> Envelope | None:
    """O e-mail com os dados de agora. Nulo quando ele já não diz a verdade ou não tem para quem."""
    tenant, arena = settings.get_settings(scope)
    panel = f"{get_settings().dashboard_url}/t/{tenant.slug}/reservas"
    timezone = scheduling.get_timezone(scope)
    compose = _about_reservation if row.reservation_id else _about_recurring
    written = compose(scope, row, tenant.name, timezone, panel)
    if written is None or arena.email is None:
        return None
    address, message = written
    if row.recipient == "staff":
        return Envelope(arena.email, message, None, None)
    if address is None:
        return None
    color = settings.get_branding(scope).primary_color
    brand = email.Brand(tenant.name, color, validators.text_on(color))
    return Envelope(address, message, brand, arena.email)


def _about_reservation(
    scope: Scope, notice: Notification, arena: str, timezone: ZoneInfo, panel: str
) -> tuple[str | None, email.Message] | None:
    event: Event = notice.event  # type: ignore[assignment]
    view = service.get(scope, notice.reservation_id)  # type: ignore[arg-type]
    row, court_name, modality_name, customer = view
    if (
        row.status not in options.STILL_TRUE[event]
        or row.ends_at <= service.db_now(scope.db)
        or (event == "reminder" and notice.dedupe_key != _reminder_key(row))
        # Um lembrete que atrasou não serve depois de o jogo começar.
        or (event == "reminder" and row.starts_at <= service.db_now(scope.db))
        # Com dois reagendamentos seguidos, só o último avisa.
        or (event == "rescheduled" and service.moved_since(scope, _change(notice)))
    ):
        return None
    about = texts.Game(
        arena=arena,
        court=court_name,
        modality=modality_name,
        code=row.code,
        starts_at=row.starts_at.astimezone(timezone),
        ends_at=row.ends_at.astimezone(timezone),
        total_cents=row.total_cents,
        deposit_cents=row.deposit_cents,
        paid_cents=payments.net_cents(scope, row.id),
        answer_until=row.expires_at.astimezone(timezone) if row.expires_at else None,
        waiting=row.status == "pending_approval",
        cancelled_by_customer=row.cancelled_by_kind == "customer",
        url=messages.link(scope, row),
    )
    if notice.recipient == "staff":
        return None, texts.for_staff(event, about, _person(customer), f"{panel}?reserva={row.id}")
    key = options.key_for("customer", event)
    note = choices(scope)[key].note if key else None
    return _address(scope, view), texts.for_customer(event, about, note)


def _change(notice: Notification) -> UUID:
    """A mudança que gerou o aviso. Ela abre a chave dele."""
    return UUID(notice.dedupe_key.partition(":")[0])


def _about_recurring(
    scope: Scope, notice: Notification, arena: str, timezone: ZoneInfo, panel: str
) -> tuple[str | None, email.Message] | None:
    event: Event = notice.event  # type: ignore[assignment]
    item = recurring.get(scope, notice.recurring_id).item  # type: ignore[arg-type]
    row, court_name, modality_name, customer = item.view
    staff = notice.recipient == "staff"
    # Para a equipe, só o que ninguém resolveu ainda.
    skipped = tuple(skip.day for skip in item.skips if not (staff and skip.seen))
    if staff and not skipped:
        return None
    if event == "recurring_started" and not (item.active and item.next_starts_at):
        return None
    first = game(row.starts_on, row.start_minute, row.duration_minutes, timezone)
    weekly = texts.Weekly(
        arena=arena,
        court=court_name,
        modality=modality_name,
        first=first.starts_at.astimezone(timezone),
        ends=first.ends_at.astimezone(timezone),
        next_game=item.next_starts_at and item.next_starts_at.astimezone(timezone),
        price_cents=row.price_cents,
        skipped=skipped,
        last_day=None if row.ended_at else row.ends_on,
    )
    if staff:
        return None, texts.weekly_for_staff(weekly, _person(customer), f"{panel}/fixos")
    return customer.email, texts.weekly_for_customer(event, weekly)


def _person(customer: Customer) -> texts.Person:
    phone = validators.phone_label(customer.phone) if customer.phone else None
    return texts.Person(email.one_line(customer.name), phone)


# Painel -----------------------------------------------------------------------------------

type NotificationView = Row[Notification, str, str, datetime | None]


def _inbox(scope: Scope) -> list[ColumnElement[bool]]:
    """Cada pessoa só alcança os próprios avisos."""
    return [
        Notification.tenant_id == scope.tenant_id,
        Notification.channel == "panel",
        Notification.user_id == scope.actor_id,
    ]


def list_inbox(scope: Scope, *, cursor: UUID | None, limit: int) -> list[NotificationView]:
    """Do mais novo para o mais antigo, com o nome atual do cliente e da quadra."""
    weekly = RecurringReservation
    query = (
        select(Notification, Customer.name, Court.name, Reservation.starts_at)
        .outerjoin(
            Reservation,
            and_(
                Reservation.tenant_id == Notification.tenant_id,
                Reservation.id == Notification.reservation_id,
            ),
        )
        .outerjoin(
            weekly,
            and_(
                weekly.tenant_id == Notification.tenant_id,
                weekly.id == Notification.recurring_id,
            ),
        )
        .join(
            Customer,
            and_(
                Customer.tenant_id == Notification.tenant_id,
                Customer.id == func.coalesce(Reservation.customer_id, weekly.customer_id),
            ),
        )
        .join(
            Court,
            and_(
                Court.tenant_id == Notification.tenant_id,
                Court.id == func.coalesce(Reservation.court_id, weekly.court_id),
            ),
        )
        .where(*_inbox(scope))
        .execution_options(populate_existing=True)
    )
    if cursor:
        query = query.where(Notification.id < cursor)
    return list(scope.db.execute(query.order_by(Notification.id.desc()).limit(limit)))


def unread(scope: Scope) -> int:
    return scope.db.scalars(
        select(func.count()).where(*_inbox(scope), Notification.read_at.is_(None))
    ).one()


def mark_read(scope: Scope, until: UUID) -> None:
    scope.db.execute(
        update(Notification)
        .where(*_inbox(scope), Notification.read_at.is_(None), Notification.id <= until)
        .values(read_at=func.now())
        .execution_options(synchronize_session=False)
    )


@dataclass(frozen=True)
class Letter:
    """Um e-mail para o cliente e o que houve com ele."""

    event: str
    status: Outcome
    created_at: datetime
    sent_at: datetime | None


@dataclass(frozen=True)
class Correspondence:
    """Os e-mails para o cliente, do mais antigo para o mais novo, e quais ainda sairiam."""

    items: list[Letter]
    sends: list[Event]
    address: str | None
    # O endereço recusou o último e-mail, então não dá para contar com o próximo.
    refused: bool


def _outcome(row: Notification) -> Outcome:
    if row.status == "queued" and row.error:
        return "retrying"
    if row.status == "failed" and row.error == REFUSED:
        return "refused"
    return row.status  # type: ignore[return-value]


def about_reservation(scope: Scope, reservation_id: UUID) -> Correspondence:
    address = _address(scope, service.get(scope, reservation_id))
    return _correspondence(scope, Notification.reservation_id == reservation_id, address)


def about_recurring(scope: Scope, recurring_id: UUID) -> Correspondence:
    address = recurring.get(scope, recurring_id).item.view[3].email
    return _correspondence(scope, Notification.recurring_id == recurring_id, address)


def _correspondence(
    scope: Scope, subject: ColumnElement[bool], address: str | None
) -> Correspondence:
    rows = scope.db.scalars(
        select(Notification).where(*_to_customer(scope, subject)).order_by(Notification.id)
    )
    items = [Letter(row.event, _outcome(row), row.created_at, row.sent_at) for row in rows]
    tried = [item.status for item in items if item.status in ("sent", "refused")]
    sends: list[Event] = []
    if address and not blocker(scope):
        chosen = choices(scope)
        sends = [event for event in options.CUSTOMER_EVENTS if _wants(chosen, "customer", event)]
    return Correspondence(items, sends, address, refused=tried[-1:] == ["refused"])
