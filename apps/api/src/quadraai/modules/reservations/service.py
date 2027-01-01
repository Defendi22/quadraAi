"""Reservas e bloqueios (PLAN.md, seção 11).

Só este arquivo grava em court_allocations. A ordem das travas é fixa: a reserva antes, as quadras
depois, sempre em ordem de id.
"""

import secrets
from collections import Counter, defaultdict
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid7
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, Row, Select, and_, delete, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import Range
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core import idempotency, metrics, outbox, security
from quadraai.core.db import after_commit
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.catalog import service as catalog
from quadraai.modules.catalog.models import Court, TenantModality
from quadraai.modules.customers import service as customers
from quadraai.modules.customers.models import Customer
from quadraai.modules.customers.schemas import CreateCustomerInput
from quadraai.modules.finance import service as finance
from quadraai.modules.identity.models import TenantUser, User
from quadraai.modules.reservations import states
from quadraai.modules.reservations.models import (
    BlockedPeriod,
    CourtAllocation,
    Reservation,
    StatusChange,
)
from quadraai.modules.reservations.schemas import (
    BlockInput,
    CreateReservationInput,
    CustomerChoice,
    QuoteInput,
    RescheduleInput,
    SlotInput,
    UpdateReservationInput,
)
from quadraai.modules.scheduling import availability as availability_rules
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.scheduling.availability import (
    CourtDay,
    Period,
    Problem,
    day_limits,
    days_between,
    durations,
    free_periods,
    occupied,
    online_problem,
    staff_problem,
    to_utc,
)
from quadraai.modules.scheduling.pricing import Price
from quadraai.modules.settings.changes import check_version

# Sem 0, O, 1, I e L, que se confundem ao ditar por telefone.
_CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
MAX_SCHEDULE_DAYS = 14
TAKEN = "Já existe uma reserva ou um bloqueio neste horário."
_UNAVAILABLE = "Este horário acabou de ser ocupado. Escolha outro."


# Ocupação ---------------------------------------------------------------------------------


def lock_courts(scope: Scope, court_ids: Iterable[UUID]) -> None:
    """Enfileira quem disputa as mesmas quadras.

    A constraint de exclusão já impede o conflito. A fila só troca uma espera cruzada, que o banco
    resolveria derrubando alguém depois de 1 segundo, por uma resposta imediata.
    """
    scope.db.execute(
        select(Court.id)
        .where(Court.tenant_id == scope.tenant_id, Court.id.in_(set(court_ids)))
        .order_by(Court.id)
        .with_for_update(key_share=True)
    )


def _range(period: Period) -> Range[datetime]:
    return Range(period.starts_at, period.ends_at, bounds="[)")


def is_overdue() -> ColumnElement[bool]:
    """Pedido cujo prazo venceu e que o worker ainda não encerrou."""
    return and_(Reservation.expires_at.is_not(None), Reservation.expires_at <= func.now())


def busy_periods(
    scope: Scope, court_ids: Collection[UUID], period: Period, *, ignore: UUID | None = None
) -> dict[UUID, list[Period]]:
    """O que ocupa cada quadra no período. Pedido vencido já não conta."""
    query = (
        select(CourtAllocation.court_id, CourtAllocation.period)
        .outerjoin(
            Reservation,
            and_(
                Reservation.tenant_id == CourtAllocation.tenant_id,
                Reservation.id == CourtAllocation.reservation_id,
            ),
        )
        .where(
            CourtAllocation.tenant_id == scope.tenant_id,
            CourtAllocation.court_id.in_(court_ids),
            CourtAllocation.period.overlaps(_range(period)),
            or_(Reservation.id.is_(None), Reservation.expires_at.is_(None), ~is_overdue()),
        )
    )
    if ignore:
        query = query.where(CourtAllocation.reservation_id.is_distinct_from(ignore))
    found: dict[UUID, list[Period]] = {court_id: [] for court_id in court_ids}
    for court_id, taken in scope.db.execute(query):
        if taken.lower and taken.upper:  # A tabela só aceita períodos com início e fim.
            found[court_id].append(Period(taken.lower, taken.upper))
    return found


def slot_unavailable() -> ApiError:
    return ApiError(409, "slot_unavailable", _UNAVAILABLE)


@contextmanager
def _no_conflict() -> Iterator[None]:
    try:
        yield
    except IntegrityError as error:
        violated = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if violated != "court_allocations_no_overlap":
            raise
        raise slot_unavailable() from error


def _release(scope: Scope, reservation: Reservation) -> None:
    scope.db.execute(
        delete(CourtAllocation).where(
            CourtAllocation.tenant_id == scope.tenant_id,
            CourtAllocation.reservation_id == reservation.id,
        )
    )


def _occupy(scope: Scope, reservation: Reservation) -> None:
    period = Period(reservation.starts_at, reservation.ends_at)
    scope.db.add(
        CourtAllocation(
            tenant_id=scope.tenant_id, court_id=reservation.court_id,
            reservation_id=reservation.id,
            period=_range(occupied(period, reservation.buffer_minutes)),
        )
    )  # fmt: skip
    with _no_conflict():
        scope.db.flush()


# Mudança de situação ----------------------------------------------------------------------


def _remember(
    scope: Scope,
    reservation: Reservation,
    before: str | None,
    actor: states.Actor,
    reason: str | None = None,
    moved_from: tuple[UUID, Period] | None = None,
    *,
    quiet: bool = False,
) -> None:
    """Guarda no histórico e pede ao worker que avise quem precisa saber.

    quiet: a mudança faz parte de outra maior, que tem o próprio aviso.
    """
    change_id = uuid7()
    if before is None:
        after_commit(scope.db, metrics.RESERVATIONS_CREATED.labels(reservation.source).inc)
    elif reservation.status == "expired":
        after_commit(scope.db, metrics.RESERVATIONS_EXPIRED.inc)
    scope.db.add(
        StatusChange(
            id=change_id,
            tenant_id=scope.tenant_id, reservation_id=reservation.id, from_status=before,
            to_status=reservation.status, actor_kind=actor, actor_user_id=scope.actor_id,
            reason=reason,
            previous_court_id=moved_from[0] if moved_from else None,
            previous_period=_range(moved_from[1]) if moved_from else None,
        )
    )  # fmt: skip
    # Presença e falta não interessam a mais ninguém.
    if not quiet and reservation.status not in ("completed", "no_show"):
        outbox.publish(
            scope.db, "reservation.changed", {"change_id": str(change_id)},
            tenant_id=scope.tenant_id,
        )  # fmt: skip


def get_change(scope: Scope, change_id: UUID) -> StatusChange | None:
    return scope.db.scalar(
        select(StatusChange).where(
            StatusChange.tenant_id == scope.tenant_id, StatusChange.id == change_id
        )
    )


def moved_since(scope: Scope, change_id: UUID) -> bool:
    """A reserva mudou de horário de novo depois desta mudança."""
    change = get_change(scope, change_id)
    if change is None:
        return False
    later = scope.db.scalar(
        select(StatusChange.id)
        .where(
            StatusChange.tenant_id == scope.tenant_id,
            StatusChange.reservation_id == change.reservation_id,
            StatusChange.previous_period.is_not(None),
            StatusChange.created_at > change.created_at,
        )
        .limit(1)
    )
    return later is not None


def change_status(
    scope: Scope,
    reservation: Reservation,
    after: states.Status,
    actor: states.Actor,
    reason: str | None = None,
    *,
    quiet: bool = False,
) -> None:
    """O único caminho entre duas situações. A linha já precisa estar travada."""
    before: states.Status = reservation.status  # type: ignore[assignment]
    if not states.can_change(before, after):
        raise _changed()
    now = db_now(scope.db)
    reservation.status = after
    if after not in states.PENDING:
        reservation.expires_at = None
    if after == "cancelled":
        reservation.cancelled_at = now
        reservation.cancelled_by_kind = actor
        reservation.cancel_reason = reason
        # O que já foi pago passa a ser assunto de novo.
        reservation.account_closed_at = None
    if after not in states.OCCUPYING:
        _release(scope, reservation)
    reservation.version += 1
    _remember(scope, reservation, before, actor, reason, quiet=quiet)
    scope.db.flush()


def _changed() -> ApiError:
    return ApiError(409, "invalid_transition", "A situação desta reserva mudou. Atualize a página.")


def db_now(db: Session) -> datetime:
    """O relógio é o do banco, igual para todos os processos."""
    return db.scalars(select(func.now())).one()


def locked(scope: Scope, reservation_id: UUID) -> Reservation:
    row = scope.db.scalar(
        select(Reservation)
        .where(Reservation.tenant_id == scope.tenant_id, Reservation.id == reservation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise not_found()
    return row


def expire_overdue(scope: Scope, court_id: UUID, period: Period) -> None:
    """Libera o horário de pedidos vencidos sem depender do worker.

    Pula os que alguém está alterando agora: se continuarem no caminho, a constraint responde.
    """
    rows = scope.db.scalars(
        select(Reservation)
        .where(
            Reservation.tenant_id == scope.tenant_id,
            Reservation.court_id == court_id,
            is_overdue(),
            Reservation.starts_at < period.ends_at,
            Reservation.ends_at
            + func.make_interval(0, 0, 0, 0, 0, Reservation.buffer_minutes) > period.starts_at,
        )
        .with_for_update(skip_locked=True)
    ).all()  # fmt: skip
    system = Scope(scope.db, scope.tenant_id, None)
    for row in rows:
        change_status(system, row, "expired", "system")


# Horário e preço --------------------------------------------------------------------------


@dataclass(frozen=True)
class Offer:
    """Uma quadra e um horário já conferidos, com o preço."""

    court: scheduling.CourtPlan
    period: Period
    price: Price
    # Duração ou horário fora das regras.
    problem: Problem | None


def _period(data: SlotInput, now: datetime) -> Period:
    starts_at = to_utc(data.starts_at)
    period = Period(starts_at, starts_at + timedelta(minutes=data.duration_minutes))
    if period.ends_at <= now:
        raise invalid(starts_at="Este horário já passou.")
    if starts_at > now + timedelta(days=731):
        raise invalid(starts_at="Escolha uma data nos próximos dois anos.")
    return period


def offered_online(court: scheduling.CourtPlan) -> bool:
    """Sem preço por hora, a página venderia de graça o que a arena ainda não definiu."""
    return court.status == "active" and court.base_price_cents > 0 and bool(court.modality_ids)


def offer_for(
    scope: Scope, data: SlotInput, modality_id: UUID, now: datetime, *, online: bool = False
) -> Offer:
    period = _period(data, now)
    timezone = scheduling.get_timezone(scope)
    first, last = _days(period, timezone)
    plan = scheduling.load_plan(scope, first, last, {data.court_id})
    return check_slot(plan, data, modality_id, now, online=online)


def _days(period: Period, timezone: ZoneInfo) -> tuple[date, date]:
    return (
        period.starts_at.astimezone(timezone).date(), period.ends_at.astimezone(timezone).date(),
    )  # fmt: skip


def check_slot(
    plan: scheduling.Plan,
    data: SlotInput,
    modality_id: UUID,
    now: datetime,
    *,
    online: bool = False,
) -> Offer:
    """Confere um horário em um plano já carregado, que precisa cobrir os dias dele."""
    period = _period(data, now)
    first, last = _days(period, plan.timezone)
    court = plan.courts.get(data.court_id)
    if court is None:
        raise invalid(court_id="Escolha uma quadra desta arena.")
    if modality_id not in court.modality_ids:
        raise invalid(modality_id="Esta quadra não recebe esta modalidade.")
    if court.status != "active":
        raise invalid(court_id="Esta quadra está fora de uso.")
    if online and not offered_online(court):
        raise invalid(court_id="Esta quadra não aceita reservas pela página.")
    problem = None
    if not data.override_rules:
        problem = staff_problem(period, court.rules, plan.opened(court, first, last))
    if online and problem is None:
        problem = online_problem(period.starts_at, court.calendar, court.rules, now, plan.timezone)
    return Offer(court, period, plan.price(court, modality_id, period), problem)


def accept(offer: Offer, quoted_total_cents: int | None) -> None:
    if offer.problem:
        raise ApiError(
            422, "booking_rule_violation", offer.problem.message,
            fields={offer.problem.field: offer.problem.message},
        )  # fmt: skip
    if quoted_total_cents not in (None, offer.price.total_cents):
        raise ApiError(409, "price_changed", "O preço mudou. Confira o novo valor e confirme.")


def price_lines(price: Price) -> list[dict[str, Any]]:
    return [
        {
            "name": line.name, "minutes": line.minutes, "price_cents": line.price_cents,
            "rule_id": str(line.rule_id) if line.rule_id else None,
        }
        for line in price.lines
    ]  # fmt: skip


@dataclass(frozen=True)
class Quote:
    total_cents: int
    deposit_cents: int
    price_lines: list[dict[str, Any]]
    problem: str | None
    can_override: bool


def quote(scope: Scope, data: QuoteInput) -> Quote:
    """Preço e situação de um horário, sem reservar nada."""
    catalog.require_modality(scope, data.modality_id)
    offer = offer_for(scope, data, data.modality_id, db_now(scope.db))
    whole = occupied(offer.period, offer.court.rules["buffer_minutes"])
    taken = busy_periods(scope, {offer.court.id}, whole, ignore=data.reservation_id)[offer.court.id]
    problem = TAKEN if taken else None
    return Quote(
        total_cents=offer.price.total_cents,
        deposit_cents=finance.deposit_cents(finance.get_settings(scope), offer.price.total_cents),
        price_lines=price_lines(offer.price),
        problem=problem or (offer.problem.message if offer.problem else None),
        can_override=not taken and offer.problem is not None,
    )


@dataclass(frozen=True)
class Slot:
    court_id: UUID
    starts_at: datetime
    ends_at: datetime
    total_cents: int


@dataclass(frozen=True)
class Availability:
    timezone: ZoneInfo
    durations: dict[UUID, list[int]]
    slots: list[Slot]


def availability(
    scope: Scope,
    day: date,
    *,
    modality_id: UUID,
    court_id: UUID | None = None,
    duration_minutes: int | None = None,
    online: bool = False,
) -> Availability:
    """Os horários livres do dia, com preço. Sem duração, usa a menor de cada quadra."""
    if not 2020 <= day.year < 2100:
        raise invalid(date="Escolha uma data mais próxima.")
    catalog.require_modality(scope, modality_id)
    catalog.require_court(scope, court_id)
    plan = scheduling.load_plan(scope, day, day, {court_id} if court_id else None)
    courts = [
        court for court in plan.courts.values()
        if court.status == "active" and modality_id in court.modality_ids
        and (offered_online(court) or not online)
    ]  # fmt: skip
    # Um jogo que começa hoje pode terminar amanhã.
    window = day_limits(day, day + timedelta(days=1), plan.timezone)
    busy = busy_periods(scope, {court.id for court in courts}, window)
    now = db_now(scope.db)
    slots = [
        Slot(
            court.id, period.starts_at, period.ends_at,
            plan.price(court, modality_id, period).total_cents,
        )
        for court in courts
        for period in free_periods(
            court.calendar, day,
            duration_minutes=duration_minutes or court.rules["min_duration_minutes"],
            rules=court.rules, busy=busy[court.id], now=now, timezone=plan.timezone,
            online=online,
        )
    ]  # fmt: skip
    return Availability(plan.timezone, {c.id: durations(c.rules) for c in courts}, slots)


# Reservas ---------------------------------------------------------------------------------


def _new_code(scope: Scope) -> str:
    while True:
        code = "".join(secrets.choice(_CODE_LETTERS) for _ in range(6))
        if not scope.db.scalar(
            select(Reservation.id).where(
                Reservation.tenant_id == scope.tenant_id, Reservation.code == code
            )
        ):
            return code


def find_customer(scope: Scope, data: CustomerChoice) -> Customer:
    """O cliente escolhido pela equipe. Fica travado contra a anonimização até o fim."""
    if data.new_customer:
        return customers.create_customer(
            scope, CreateCustomerInput(**data.new_customer.model_dump())
        )
    found = scope.db.scalar(
        select(Customer)
        .where(
            Customer.tenant_id == scope.tenant_id,
            Customer.id == data.customer_id,
            Customer.anonymized_at.is_(None),
        )
        .with_for_update(read=True, key_share=True)
    )
    if found is None:
        raise invalid(customer_id="Escolha um cliente desta arena.")
    return found


def _policy(rules: dict[str, Any]) -> dict[str, Any]:
    """O que a pessoa aceitou. Mudar a regra depois não altera reservas existentes."""
    keys = (
        "cancel_until_minutes", "reschedule_until_minutes", "max_reschedules",
        "late_tolerance_minutes",
    )  # fmt: skip
    return {key: rules[key] for key in keys}


def create(scope: Scope, data: CreateReservationInput, *, key: str) -> UUID:
    """Cria a reserva da equipe. Repetir a mesma chave devolve a que já foi criada."""
    reservation_id = uuid7()
    claimed = idempotency.claim(
        scope.db, scope.tenant_id, f"reservation:{scope.actor_id}", key,
        data.model_dump(mode="json"), reservation_id,
    )  # fmt: skip
    if claimed == reservation_id:
        place(
            scope, reservation_id, data, data.modality_id, lambda _: find_customer(scope, data),
            source="staff", quoted_total_cents=data.quoted_total_cents,
            internal_notes=data.internal_notes or None,
        )  # fmt: skip
    return claimed


def place(
    scope: Scope,
    reservation_id: UUID,
    slot: SlotInput,
    modality_id: UUID,
    choose_customer: Callable[[scheduling.CourtPlan], Customer],
    *,
    source: states.Source,
    quoted_total_cents: int | None,
    **details: Any,
) -> Reservation:
    """Confere tudo e ocupa a quadra. É o mesmo caminho para a equipe e para a página.

    A pessoa é buscada antes de mexer em outros pedidos: a anonimização trava o cliente e depois
    as reservas dele, e a ordem contrária faria um esperar o outro.
    """
    online = source == "online"
    require_active_modality(scope, modality_id)
    lock_courts(scope, [slot.court_id])
    now = db_now(scope.db)
    offer = offer_for(scope, slot, modality_id, now, online=online)
    accept(offer, quoted_total_cents)
    rules, period, total = offer.court.rules, offer.period, offer.price.total_cents
    customer = choose_customer(offer.court)
    waits = online and rules["requires_approval"]
    return write(
        scope, reservation_id, offer, modality_id, customer.id,
        source=source, actor="customer" if online else "staff",
        total_cents=total, lines=price_lines(offer.price),
        deposit_cents=finance.deposit_cents(finance.get_settings(scope), total),
        expires_at=answer_until(rules, now, period.starts_at) if waits else None,
        **details,
    )  # fmt: skip


def require_active_modality(scope: Scope, modality_id: UUID) -> None:
    active = scope.db.scalar(
        select(TenantModality.is_active).where(
            TenantModality.tenant_id == scope.tenant_id, TenantModality.id == modality_id
        )
    )
    if active is None:
        raise invalid(modality_id="Escolha uma modalidade desta arena.")
    if not active:
        raise invalid(modality_id="Esta modalidade está desativada.")


def write(
    scope: Scope,
    reservation_id: UUID,
    offer: Offer,
    modality_id: UUID,
    customer_id: UUID,
    *,
    source: states.Source,
    actor: states.Actor,
    total_cents: int,
    lines: list[dict[str, Any]],
    deposit_cents: int = 0,
    expires_at: datetime | None = None,
    **details: Any,
) -> Reservation:
    """Grava uma reserva já conferida e ocupa a quadra, que precisa estar travada."""
    rules, period = offer.court.rules, offer.period
    # O link que o cliente recebe por e-mail ou WhatsApp, seja quem for que reservou.
    if "access_token_hash" not in details:
        token, details["access_token_hash"] = security.new_token()
        details["access_token_encrypted"] = security.encrypt(token)
    expire_overdue(scope, offer.court.id, occupied(period, rules["buffer_minutes"]))
    reservation = Reservation(
        id=reservation_id,
        tenant_id=scope.tenant_id,
        code=_new_code(scope),
        court_id=offer.court.id,
        modality_id=modality_id,
        customer_id=customer_id,
        starts_at=period.starts_at,
        ends_at=period.ends_at,
        buffer_minutes=rules["buffer_minutes"],
        # Só o que espera resposta tem prazo.
        status="pending_approval" if expires_at else "confirmed",
        expires_at=expires_at,
        source=source,
        total_cents=total_cents,
        deposit_cents=deposit_cents,
        price_breakdown=lines,
        policy_snapshot=_policy(rules),
        **details,
    )
    scope.db.add(reservation)
    scope.db.flush()
    _occupy(scope, reservation)
    # Os jogos de um horário fixo nascem juntos, e o aviso é um só.
    _remember(scope, reservation, None, actor, quiet=source == "recurring")
    return reservation


def answer_until(rules: Mapping[str, Any], now: datetime, starts_at: datetime) -> datetime:
    """Ninguém responde a um pedido depois da hora do jogo."""
    return min(now + timedelta(minutes=rules["approval_timeout_minutes"]), starts_at)


def reschedule(scope: Scope, reservation_id: UUID, data: RescheduleInput) -> None:
    """Muda o horário ou a quadra da mesma reserva e recalcula o preço."""
    reservation = locked(scope, reservation_id)
    now = db_now(scope.db)
    if "reschedule" not in states.actions(
        reservation.status, reservation.starts_at, now  # type: ignore[arg-type]
    ):  # fmt: skip
        raise _changed()
    check_version(reservation.version, data.version)
    catalog.require_court(scope, data.court_id)
    lock_courts(scope, {reservation.court_id, data.court_id})
    offer = offer_for(scope, data, reservation.modality_id, now)
    accept(offer, data.quoted_total_cents)
    before = Period(reservation.starts_at, reservation.ends_at)
    if (offer.court.id, offer.period) == (reservation.court_id, before):
        return
    moved_from = (reservation.court_id, before)
    buffer = offer.court.rules["buffer_minutes"]
    expire_overdue(scope, offer.court.id, occupied(offer.period, buffer))

    _release(scope, reservation)
    reservation.court_id = offer.court.id
    reservation.starts_at, reservation.ends_at = offer.period.starts_at, offer.period.ends_at
    reservation.buffer_minutes = buffer
    if reservation.total_cents != offer.price.total_cents:
        reservation.account_closed_at = None
    reservation.total_cents = offer.price.total_cents
    # O horário fixo não tem sinal por jogo.
    if not reservation.recurring_id:
        reservation.deposit_cents = finance.deposit_cents(
            finance.get_settings(scope), offer.price.total_cents
        )
    reservation.price_breakdown = price_lines(offer.price)
    if reservation.expires_at:
        reservation.expires_at = min(reservation.expires_at, offer.period.starts_at)
    reservation.version += 1
    scope.db.flush()
    _occupy(scope, reservation)
    _remember(scope, reservation, reservation.status, "staff", moved_from=moved_from)


_AFTER: dict[states.Action, states.Status] = {
    "approve": "confirmed",
    "reject": "rejected",
    "cancel": "cancelled",
    "no_show": "no_show",
    "attended": "completed",
}


def act(
    scope: Scope, reservation_id: UUID, action: states.Action, reason: str | None = None
) -> None:
    """Aprovar, recusar, cancelar e marcar presença ou falta."""
    reservation = locked(scope, reservation_id)
    now = db_now(scope.db)
    if action not in states.actions(
        reservation.status, reservation.starts_at, now  # type: ignore[arg-type]
    ):  # fmt: skip
        raise _changed()
    if reservation.expires_at and reservation.expires_at <= now:
        raise ApiError(409, "request_expired", "O prazo para responder a este pedido acabou.")
    change_status(scope, reservation, _AFTER[action], "staff", reason)


def update(scope: Scope, reservation_id: UUID, data: UpdateReservationInput) -> None:
    reservation = locked(scope, reservation_id)
    check_version(reservation.version, data.version)
    notes = data.internal_notes or None
    if notes != reservation.internal_notes:
        reservation.internal_notes = notes
        reservation.version += 1


# Consulta ---------------------------------------------------------------------------------

type ReservationView = Row[Reservation, str, str, Customer]


def views(scope: Scope) -> Select[Reservation, str, str, Customer]:
    return (
        select(Reservation, Court.name, TenantModality.name, Customer)
        .join(
            Court,
            and_(Court.tenant_id == Reservation.tenant_id, Court.id == Reservation.court_id),
        )
        .join(
            TenantModality,
            and_(
                TenantModality.tenant_id == Reservation.tenant_id,
                TenantModality.id == Reservation.modality_id,
            ),
        )
        .join(
            Customer,
            and_(
                Customer.tenant_id == Reservation.tenant_id,
                Customer.id == Reservation.customer_id,
            ),
        )
        .where(Reservation.tenant_id == scope.tenant_id)
        .execution_options(populate_existing=True)
    )


def get(scope: Scope, reservation_id: UUID) -> ReservationView:
    found = scope.db.execute(views(scope).where(Reservation.id == reservation_id)).one_or_none()
    if found is None:
        raise not_found()
    return found


def list_reservations(
    scope: Scope,
    *,
    statuses: Sequence[states.Status],
    customer_id: UUID | None,
    search: str,
    search_contacts: bool,
    first: date | None,
    last: date | None,
    soonest: bool,
    cursor: UUID | None,
    limit: int,
) -> list[ReservationView]:
    query = views(scope)
    if statuses:
        query = query.where(Reservation.status.in_(statuses))
    if customer_id:
        query = query.where(Reservation.customer_id == customer_id)
    if search.strip():
        person = customers.matches(search.strip(), contacts=search_contacts)
        query = query.where(or_(Reservation.code == search.strip().upper(), person))
    timezone = scheduling.get_timezone(scope)
    if first:
        query = query.where(Reservation.starts_at >= day_limits(first, first, timezone).starts_at)
    if last:
        query = query.where(Reservation.starts_at < day_limits(last, last, timezone).ends_at)
    order = tuple_(Reservation.starts_at, Reservation.id)
    if cursor:
        edge = (
            select(Reservation.starts_at, Reservation.id)
            .where(Reservation.tenant_id == scope.tenant_id, Reservation.id == cursor)
            .scalar_subquery()
        )
        query = query.where(order > edge if soonest else order < edge)
    columns = (Reservation.starts_at, Reservation.id)
    query = query.order_by(*(columns if soonest else [column.desc() for column in columns]))
    return list(scope.db.execute(query.limit(limit)))


def of_customer(scope: Scope, customer_id: UUID) -> list[ReservationView]:
    """Todas as reservas de uma pessoa, da mais nova para a mais antiga."""
    query = views(scope).where(Reservation.customer_id == customer_id)
    return list(
        scope.db.execute(query.order_by(Reservation.starts_at.desc(), Reservation.id.desc()))
    )


def reasons_of(scope: Scope, customer_id: UUID) -> dict[UUID, list[str]]:
    """O que foi escrito ao cancelar ou recusar as reservas de uma pessoa."""
    found: dict[UUID, list[str]] = defaultdict(list)
    for reservation_id, reason in scope.db.execute(
        select(StatusChange.reservation_id, StatusChange.reason)
        .join(
            Reservation,
            and_(
                Reservation.tenant_id == StatusChange.tenant_id,
                Reservation.id == StatusChange.reservation_id,
            ),
        )
        .where(
            StatusChange.tenant_id == scope.tenant_id,
            Reservation.customer_id == customer_id,
        )
        .order_by(StatusChange.id)
    ):
        if reason:
            found[reservation_id].append(reason)
    return found


type HistoryView = Row[StatusChange, str | None, str | None]


def history(scope: Scope, reservation_id: UUID) -> list[HistoryView]:
    """Da criação até agora, com o nome de quem fez e o da quadra anterior."""
    return list(
        scope.db.execute(
            select(StatusChange, User.name, Court.name)
            .outerjoin(
                TenantUser,
                and_(
                    TenantUser.tenant_id == StatusChange.tenant_id,
                    TenantUser.user_id == StatusChange.actor_user_id,
                ),
            )
            .outerjoin(User, User.id == TenantUser.user_id)
            .outerjoin(
                Court,
                and_(
                    Court.tenant_id == StatusChange.tenant_id,
                    Court.id == StatusChange.previous_court_id,
                ),
            )
            .where(
                StatusChange.tenant_id == scope.tenant_id,
                StatusChange.reservation_id == reservation_id,
            )
            .order_by(StatusChange.id)
        )
    )


@dataclass(frozen=True)
class Schedule:
    timezone: ZoneInfo
    courts: list[tuple[UUID, str, str]]
    opened: list[tuple[UUID, Period]]
    reservations: list[ReservationView]
    blocks: list[BlockedPeriod]


def schedule(scope: Scope, first: date, last: date, court_id: UUID | None) -> Schedule:
    """Tudo que acontece nas quadras entre dois dias, inclusive."""
    if last < first:
        raise invalid(to="O fim precisa ser depois do início.")
    if (last - first).days >= MAX_SCHEDULE_DAYS:
        raise invalid(to=f"Escolha até {MAX_SCHEDULE_DAYS} dias.")
    catalog.require_court(scope, court_id)
    plan = scheduling.load_plan(scope, first, last, {court_id} if court_id else None)
    window = day_limits(first, last, plan.timezone)
    query = views(scope).where(
        Reservation.status.in_(states.OCCUPYING),
        Reservation.starts_at < window.ends_at,
        Reservation.ends_at > window.starts_at,
        # Um jogo dura até 24 horas. Sem isto, o banco lê todo o passado da arena.
        Reservation.starts_at > window.starts_at - timedelta(hours=24),
    )
    if court_id:
        query = query.where(Reservation.court_id == court_id)
    rows = list(scope.db.execute(query.order_by(Reservation.starts_at, Reservation.id)))
    courts = {court.id: (court.id, court.name, court.status) for court in plan.courts.values()}
    # Uma quadra arquivada continua na agenda dos dias em que recebeu jogos.
    for row in rows:
        courts.setdefault(row[0].court_id, (row[0].court_id, row[1], "archived"))
    return Schedule(
        timezone=plan.timezone,
        courts=list(courts.values()),
        opened=[
            (court.id, Period(max(item.starts_at, window.starts_at),
                              min(item.ends_at, window.ends_at)))
            for court in plan.courts.values()
            for item in plan.opened(court, first, last)
            if item.overlaps(window)
        ],
        reservations=rows,
        blocks=list_blocks(scope, window, court_id),
    )  # fmt: skip


@dataclass(frozen=True)
class DayLoad:
    date: date
    # As que começam neste dia.
    reservations: int
    percent: int | None


def occupancy(scope: Scope, first: date, last: date) -> list[DayLoad]:
    """Quantas reservas cada dia tem e quanto do tempo à venda elas ocupam."""
    found = schedule(scope, first, last, None)
    active = [court_id for court_id, _, status in found.courts if status == "active"]
    opened, blocked, taken = (defaultdict[UUID, list[Period]](list) for _ in range(3))
    for court_id, period in found.opened:
        opened[court_id].append(period)
    for block in found.blocks:
        blocked[block.court_id].append(Period(block.starts_at, block.ends_at))
    for row, *_ in found.reservations:
        taken[row.court_id].append(Period(row.starts_at, row.ends_at))
    starts = Counter(
        row.starts_at.astimezone(found.timezone).date() for row, *_ in found.reservations
    )
    courts = [CourtDay(opened[item], blocked[item], taken[item]) for item in active]
    return [
        DayLoad(
            day,
            starts[day],
            availability_rules.occupancy(courts, day_limits(day, day, found.timezone)),
        )
        for day in days_between(first, last)
    ]


# Bloqueios --------------------------------------------------------------------------------


def list_blocks(scope: Scope, window: Period, court_id: UUID | None = None) -> list[BlockedPeriod]:
    query = select(BlockedPeriod).where(
        BlockedPeriod.tenant_id == scope.tenant_id,
        BlockedPeriod.removed_at.is_(None),
        BlockedPeriod.starts_at < window.ends_at,
        BlockedPeriod.ends_at > window.starts_at,
    )
    if court_id:
        query = query.where(BlockedPeriod.court_id == court_id)
    return list(scope.db.scalars(query.order_by(BlockedPeriod.starts_at, BlockedPeriod.id)))


def _record_block(scope: Scope, action: str, block: BlockedPeriod) -> None:
    values = {
        "court_id": str(block.court_id), "starts_at": block.starts_at.isoformat(),
        "ends_at": block.ends_at.isoformat(), "reason": block.reason,
    }  # fmt: skip
    created = action == "created"
    audit.record(
        scope.db, f"blocked_period.{action}", "blocked_period", actor_kind="staff",
        tenant_id=scope.tenant_id, actor_user_id=scope.actor_id, entity_id=block.id,
        changes={key: [None, value] if created else [value, None] for key, value in values.items()},
    )  # fmt: skip


def create_blocks(scope: Scope, data: BlockInput) -> list[BlockedPeriod]:
    """Um bloqueio por quadra. Ou todas ficam bloqueadas, ou nenhuma."""
    period = Period(to_utc(data.starts_at), to_utc(data.ends_at))
    if period.ends_at <= period.starts_at:
        raise invalid(ends_at="O fim precisa ser depois do início.")
    if period.ends_at <= db_now(scope.db):
        raise invalid(ends_at="Este horário já passou.")
    if period.ends_at - period.starts_at > timedelta(days=366):
        raise invalid(ends_at="Bloqueie até um ano por vez.")
    names = {row.id: row.name for row, *_ in catalog.list_courts(scope)}
    court_ids = sorted(set(data.court_ids if data.court_ids is not None else names))
    if not court_ids or not names.keys() >= set(court_ids):
        raise invalid(court_ids="Escolha uma quadra desta arena.")

    lock_courts(scope, court_ids)
    for court_id in court_ids:
        expire_overdue(scope, court_id, period)
    busy = busy_periods(scope, court_ids, period)
    if taken := [names[court_id] for court_id in court_ids if busy[court_id]]:
        raise ApiError(
            409, "slot_unavailable",
            f"Já existe reserva ou bloqueio neste período em: {', '.join(taken)}.",
        )  # fmt: skip
    blocks = [
        BlockedPeriod(
            id=uuid7(), tenant_id=scope.tenant_id, court_id=court_id,
            starts_at=period.starts_at, ends_at=period.ends_at, reason=data.reason,
            created_by=scope.actor_id,
        )
        for court_id in court_ids
    ]  # fmt: skip
    scope.db.add_all(blocks)
    scope.db.flush()
    scope.db.add_all(
        CourtAllocation(
            tenant_id=scope.tenant_id, court_id=block.court_id, blocked_period_id=block.id,
            period=_range(period),
        )
        for block in blocks
    )  # fmt: skip
    with _no_conflict():
        scope.db.flush()
    for block in blocks:
        _record_block(scope, "created", block)
    return blocks


def remove_block(scope: Scope, block_id: UUID) -> None:
    block = scope.db.scalar(
        select(BlockedPeriod)
        .where(
            BlockedPeriod.tenant_id == scope.tenant_id,
            BlockedPeriod.id == block_id,
            BlockedPeriod.removed_at.is_(None),
        )
        .with_for_update()
    )
    if block is None:
        raise not_found()
    block.removed_at = datetime.now(UTC)
    scope.db.execute(
        delete(CourtAllocation).where(
            CourtAllocation.tenant_id == scope.tenant_id,
            CourtAllocation.blocked_period_id == block.id,
        )
    )
    _record_block(scope, "removed", block)
