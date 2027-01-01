"""Horário fixo semanal (PLAN.md, seção 11.8).

Cada jogo é uma reserva comum, com a própria ocupação. A ordem das travas é a do resto do módulo:
o horário fixo, depois as reservas, depois a quadra.
"""

from collections import defaultdict
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Literal
from uuid import UUID, uuid7
from zoneinfo import ZoneInfo

from sqlalchemy import Row, Select, and_, func, or_, select, update

from quadraai.core import idempotency, outbox
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.catalog import service as catalog
from quadraai.modules.catalog.models import Court, TenantModality
from quadraai.modules.customers.models import Customer
from quadraai.modules.reservations import service, states
from quadraai.modules.reservations.models import (
    RecurringReservation,
    RecurringSkip,
    Reservation,
)
from quadraai.modules.reservations.recurrence import (
    MAX_START_DAYS,
    WEEK,
    game,
    is_over,
    weekly,
    window_end,
)
from quadraai.modules.reservations.schemas import CreateRecurringInput, RecurringSlot, SlotInput
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.scheduling.availability import Period, occupied
from quadraai.modules.settings import entitlements

MODULE = "recurring"
_PROMISED = "Outro horário fixo já conta com esta data."
_CHOSEN = "Pulada pela equipe."
_ENDED = "Horário fixo encerrado"


# Datas ------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Day:
    """Uma data do horário fixo: ou dá para jogar, ou há um motivo para não dar."""

    day: date
    offer: service.Offer | None
    problem: str | None


def _promised(
    scope: Scope,
    court_id: UUID,
    first: date,
    last: date,
    timezone: ZoneInfo,
    before: UUID | None,
) -> list[Period]:
    """Jogos que outros horários fixos ainda vão gerar.

    before: só os mais antigos que este. Sem a ordem, dois horários que disputam a mesma data
    a pulariam os dois.
    """
    query = select(RecurringReservation).where(
        RecurringReservation.tenant_id == scope.tenant_id,
        RecurringReservation.court_id == court_id,
        RecurringReservation.ended_at.is_(None),
    )
    if before:
        query = query.where(RecurringReservation.id < before)
    # Um jogo da véspera pode passar da meia-noite.
    return [
        game(day, row.start_minute, row.duration_minutes, timezone)
        for row in scope.db.scalars(query)
        for day in weekly(row.generated_until + WEEK, last + timedelta(days=1), row.ends_on)
        if day >= first - timedelta(days=1)
    ]


def _survey(
    scope: Scope,
    slot: RecurringSlot | RecurringReservation,
    days: list[date],
    now: datetime,
    *,
    before: UUID | None = None,
) -> list[Day]:
    """Confere cada data com as regras de uma reserva comum.

    Só um problema da data vira motivo. Quadra ou modalidade que não serve é erro do pedido todo.
    """
    service.require_active_modality(scope, slot.modality_id)
    last = days[-1] + timedelta(days=1)
    plan = scheduling.load_plan(scope, days[0], last, {slot.court_id})
    court = plan.courts.get(slot.court_id)
    buffer = court.rules["buffer_minutes"] if court else 0
    games = [game(day, slot.start_minute, slot.duration_minutes, plan.timezone) for day in days]
    window = Period(games[0].starts_at, occupied(games[-1], buffer).ends_at)
    busy = service.busy_periods(scope, {slot.court_id}, window)[slot.court_id]
    promised = [
        occupied(period, buffer)
        for period in _promised(scope, slot.court_id, days[0], last, plan.timezone, before)
    ]
    found = []
    for day, period in zip(days, games, strict=True):
        wanted = SlotInput(
            court_id=slot.court_id, starts_at=period.starts_at,
            duration_minutes=slot.duration_minutes,
        )  # fmt: skip
        try:
            offer = service.check_slot(plan, wanted, slot.modality_id, now)
        except ApiError as error:
            if not error.fields or "starts_at" not in error.fields:
                raise
            found.append(Day(day, None, error.fields["starts_at"]))
            continue
        whole = occupied(period, buffer)
        problem = offer.problem.message if offer.problem else None
        if any(whole.overlaps(item) for item in busy):
            problem = service.TAKEN
        elif any(whole.overlaps(item) for item in promised):
            problem = _PROMISED
        found.append(Day(day, offer, problem))
    return found


def _today(scope: Scope, now: datetime) -> date:
    return now.astimezone(scheduling.get_timezone(scope)).date()


def _first_days(scope: Scope, slot: RecurringSlot, now: datetime) -> list[date]:
    today = _today(scope, now)
    if slot.starts_on < today:
        raise invalid(starts_on="Escolha hoje ou uma data à frente.")
    if slot.starts_on > today + timedelta(days=MAX_START_DAYS):
        raise invalid(starts_on=f"Comece nos próximos {MAX_START_DAYS} dias.")
    if slot.ends_on and slot.ends_on < slot.starts_on:
        raise invalid(ends_on="O fim precisa ser depois do primeiro jogo.")
    return weekly(slot.starts_on, window_end(slot.starts_on), slot.ends_on)


# Criação ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Preview:
    price_cents: int
    price_lines: list[dict[str, Any]]
    days: list[Day]


def preview(scope: Scope, slot: RecurringSlot) -> Preview:
    """As datas das primeiras oito semanas e o preço de cada jogo, sem gravar nada."""
    catalog.require_court(scope, slot.court_id)
    now = service.db_now(scope.db)
    days = _survey(scope, slot, _first_days(scope, slot, now), now)
    # O preço é o do primeiro jogo que vai acontecer.
    offer = next(
        (item.offer for item in days if not item.problem),
        next((item.offer for item in days if item.offer), None),
    )
    return Preview(
        price_cents=offer.price.total_cents if offer else 0,
        price_lines=service.price_lines(offer.price) if offer else [],
        days=days,
    )


def create(scope: Scope, data: CreateRecurringInput, *, key: str) -> UUID:
    """Cria o horário fixo e os jogos das primeiras oito semanas, tudo ou nada."""
    recurring_id = uuid7()
    claimed = idempotency.claim(
        scope.db, scope.tenant_id, f"recurring:{scope.actor_id}", key,
        data.model_dump(mode="json"), recurring_id,
    )  # fmt: skip
    if claimed == recurring_id:
        _start(scope, recurring_id, data)
    return claimed


def _start(scope: Scope, recurring_id: UUID, data: CreateRecurringInput) -> None:
    catalog.require_court(scope, data.court_id)
    service.lock_courts(scope, [data.court_id])
    now = service.db_now(scope.db)
    days = _survey(scope, data, _first_days(scope, data, now), now)
    if any(item.problem and item.day not in data.skip for item in days):
        raise ApiError(
            409, "conflicts_changed",
            "As datas livres mudaram. Confira a lista e confirme de novo.",
        )  # fmt: skip
    kept = [item for item in days if item.day not in data.skip]
    if not kept or not kept[0].offer:
        raise ApiError(
            422, "no_dates_left", "Nenhuma destas datas está livre. Escolha outro horário."
        )
    price = kept[0].offer.price
    if data.quoted_price_cents not in (None, price.total_cents):
        raise ApiError(409, "price_changed", "O preço mudou. Confira o novo valor e confirme.")
    customer = service.find_customer(scope, data)
    row = RecurringReservation(
        id=recurring_id,
        tenant_id=scope.tenant_id,
        court_id=data.court_id,
        modality_id=data.modality_id,
        customer_id=customer.id,
        starts_on=data.starts_on,
        ends_on=data.ends_on,
        start_minute=data.start_minute,
        duration_minutes=data.duration_minutes,
        price_cents=price.total_cents,
        price_breakdown=service.price_lines(price),
        generated_until=days[-1].day,
        created_by=scope.actor_id,
    )
    scope.db.add(row)
    scope.db.flush()
    _generate(scope, row, days, skip=data.skip, actor="staff")
    _announce(scope, row, "started")
    _record(
        scope, "created", row,
        {
            "customer_id": [None, str(row.customer_id)], "court_id": [None, str(row.court_id)],
            "starts_on": [None, row.starts_on.isoformat()],
            "ends_on": [None, row.ends_on.isoformat() if row.ends_on else None],
            "start_minute": [None, row.start_minute], "price_cents": [None, row.price_cents],
        },
    )  # fmt: skip


def _generate(
    scope: Scope,
    row: RecurringReservation,
    days: list[Day],
    *,
    skip: Collection[date] = (),
    actor: states.Actor,
) -> int:
    """Cada data vira um jogo ou um registro de que foi pulada. A quadra já está travada."""
    created = 0
    for item in days:
        if item.day in skip or item.problem or not item.offer:
            scope.db.add(
                RecurringSkip(
                    tenant_id=scope.tenant_id, recurring_id=row.id, day=item.day,
                    reason=item.problem or _CHOSEN, seen=item.day in skip,
                )
            )  # fmt: skip
            continue
        service.write(
            scope, uuid7(), item.offer, row.modality_id, row.customer_id,
            source="recurring", actor=actor, total_cents=row.price_cents,
            lines=row.price_breakdown, recurring_id=row.id, recurring_on=item.day,
        )  # fmt: skip
        created += 1
    scope.db.flush()
    return created


def _announce(
    scope: Scope, row: RecurringReservation, event: Literal["started", "ended", "skipped"]
) -> None:
    """Um aviso só para todos os jogos que mudaram."""
    outbox.publish(
        scope.db, "recurring.changed",
        {"recurring_id": str(row.id), "event": event, "change_id": str(uuid7())},
        tenant_id=scope.tenant_id,
    )  # fmt: skip


def _record(
    scope: Scope, action: str, row: RecurringReservation, changes: dict[str, list[Any]]
) -> None:
    audit.record(
        scope.db, f"recurring.{action}", "recurring_reservation", actor_kind="staff",
        tenant_id=scope.tenant_id, actor_user_id=scope.actor_id, entity_id=row.id,
        changes={key: pair for key, pair in changes.items() if pair[0] != pair[1]},
    )  # fmt: skip


# Renovação --------------------------------------------------------------------------------


def extend(scope: Scope, recurring_id: UUID) -> int:
    """Completa a janela de oito semanas. Uma data que não serve é pulada e vira aviso."""
    row = scope.db.scalar(
        select(RecurringReservation)
        .where(
            RecurringReservation.tenant_id == scope.tenant_id,
            RecurringReservation.id == recurring_id,
        )
        # Se alguém está encerrando agora, a próxima passada resolve.
        .with_for_update(skip_locked=True)
    )
    if row is None:
        return 0
    # Sem o módulo, nada é decidido. Se ele voltar, a geração continua de onde parou.
    if not entitlements.module_states(scope.db, scope.tenant_id, with_pending=False)[
        MODULE
    ].effective:
        return 0
    now = service.db_now(scope.db)
    today = _today(scope, now)
    if is_over(row.ends_on, row.ended_at, today):
        return 0
    days = weekly(row.generated_until + WEEK, window_end(today), row.ends_on)
    if not days:
        return 0
    row.generated_until = days[-1]
    # Datas que passaram com a geração parada não viram nem jogo nem aviso.
    if not (ahead := [day for day in days if day >= today]):
        return 0
    service.lock_courts(scope, [row.court_id])
    try:
        surveyed = _survey(scope, row, ahead, now, before=row.id)
    except ApiError as error:
        # Quadra fora de uso ou modalidade desativada valem para todas as datas.
        reason = next(iter((error.fields or {}).values()), error.detail)
        surveyed = [Day(day, None, reason) for day in ahead]
    created = _generate(scope, row, surveyed, actor="system")
    if created < len(surveyed):
        _announce(scope, row, "skipped")
    return created


def mark_seen(scope: Scope, recurring_id: UUID, days: Collection[date]) -> None:
    """Dispensa o aviso das datas que a equipe já resolveu com o cliente."""
    get(scope, recurring_id)
    scope.db.execute(
        update(RecurringSkip)
        .where(
            RecurringSkip.tenant_id == scope.tenant_id,
            RecurringSkip.recurring_id == recurring_id,
            RecurringSkip.day.in_(days),
        )
        .values(seen=True)
    )


# Encerramento -----------------------------------------------------------------------------


def end(scope: Scope, recurring_id: UUID, ends_on: date | None) -> None:
    """Encerra agora ou depois de uma data. Cancela os jogos à frente e preserva os passados."""
    row = scope.db.scalar(
        select(RecurringReservation)
        .where(
            RecurringReservation.tenant_id == scope.tenant_id,
            RecurringReservation.id == recurring_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise not_found()
    now = service.db_now(scope.db)
    today = _today(scope, now)
    if is_over(row.ends_on, row.ended_at, today):
        raise ApiError(409, "recurring_ended", "Este horário fixo já foi encerrado.")
    before = row.ends_on.isoformat() if row.ends_on else None
    if ends_on is None:
        row.ended_at = now
    else:
        if ends_on < max(today, row.starts_on):
            raise invalid(ends_on="Escolha uma data a partir de hoje e do primeiro jogo.")
        if row.ends_on and ends_on >= row.ends_on:
            raise invalid(ends_on="Este horário fixo já termina antes disso.")
        row.ends_on = ends_on
    timezone = scheduling.get_timezone(scope)
    games = scope.db.scalars(
        select(Reservation)
        .where(
            Reservation.tenant_id == scope.tenant_id,
            Reservation.recurring_id == row.id,
            Reservation.status == "confirmed",
            Reservation.starts_at > now,
        )
        .order_by(Reservation.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    for item in games:
        # Vale a data em que o jogo vai acontecer, mesmo que ele tenha sido reagendado.
        if ends_on is None or item.starts_at.astimezone(timezone).date() > ends_on:
            service.change_status(scope, item, "cancelled", "staff", _ENDED, quiet=True)
    _announce(scope, row, "ended")
    _record(
        scope, "ended", row,
        {"customer_id": [str(row.customer_id), None],
         "ends_on": [before, (ends_on or today).isoformat()]},
    )  # fmt: skip


# Consulta ---------------------------------------------------------------------------------

type RecurringView = Row[RecurringReservation, str, str, Customer]


@dataclass(frozen=True)
class Item:
    view: RecurringView
    active: bool
    next_starts_at: datetime | None
    # As datas à frente que não viraram jogo.
    skips: list[RecurringSkip]


def _views(scope: Scope) -> Select[RecurringReservation, str, str, Customer]:
    row = RecurringReservation
    return (
        select(row, Court.name, TenantModality.name, Customer)
        .join(Court, and_(Court.tenant_id == row.tenant_id, Court.id == row.court_id))
        .join(
            TenantModality,
            and_(
                TenantModality.tenant_id == row.tenant_id, TenantModality.id == row.modality_id
            ),
        )
        .join(Customer, and_(Customer.tenant_id == row.tenant_id, Customer.id == row.customer_id))
        .where(row.tenant_id == scope.tenant_id)
        .execution_options(populate_existing=True)
    )  # fmt: skip


def _items(scope: Scope, views: list[RecurringView], today: date) -> list[Item]:
    ids = [view[0].id for view in views]
    following: dict[UUID, datetime] = {
        recurring_id: starts_at
        for recurring_id, starts_at in scope.db.execute(
            select(Reservation.recurring_id, func.min(Reservation.starts_at))
            .where(
                Reservation.tenant_id == scope.tenant_id,
                Reservation.recurring_id.in_(ids),
                Reservation.status == "confirmed",
                Reservation.starts_at > func.now(),
            )
            .group_by(Reservation.recurring_id)
        )
        if recurring_id
    }
    skips: dict[UUID, list[RecurringSkip]] = defaultdict(list)
    for skip in scope.db.scalars(
        select(RecurringSkip)
        .where(
            RecurringSkip.tenant_id == scope.tenant_id,
            RecurringSkip.recurring_id.in_(ids),
            RecurringSkip.day >= today,
        )
        .order_by(RecurringSkip.day)
    ):
        skips[skip.recurring_id].append(skip)
    return [
        Item(
            view,
            active=not is_over(view[0].ends_on, view[0].ended_at, today),
            next_starts_at=following.get(view[0].id),
            skips=skips[view[0].id],
        )
        for view in views
    ]


def list_active(scope: Scope) -> list[Item]:
    """Na ordem da semana, a partir de segunda."""
    today = _today(scope, service.db_now(scope.db))
    row = RecurringReservation
    query = _views(scope).where(
        row.ended_at.is_(None), or_(row.ends_on.is_(None), row.ends_on >= today)
    )
    views = sorted(
        scope.db.execute(query),
        key=lambda view: (view[0].starts_on.isoweekday(), view[0].start_minute, view[1]),
    )
    return _items(scope, views, today)


def of_customer(scope: Scope, customer_id: UUID) -> list[RecurringView]:
    """Todos os de uma pessoa, com os encerrados."""
    row = RecurringReservation
    query = _views(scope).where(row.customer_id == customer_id)
    return list(scope.db.execute(query.order_by(row.starts_on.desc(), row.id.desc())))


@dataclass(frozen=True)
class Detail:
    item: Item
    # De hoje em diante, com os cancelados.
    games: list[Reservation]


def get(scope: Scope, recurring_id: UUID) -> Detail:
    view = scope.db.execute(
        _views(scope).where(RecurringReservation.id == recurring_id)
    ).one_or_none()
    if view is None:
        raise not_found()
    today = _today(scope, service.db_now(scope.db))
    timezone = scheduling.get_timezone(scope)
    games = scope.db.scalars(
        select(Reservation)
        .where(
            Reservation.tenant_id == scope.tenant_id,
            Reservation.recurring_id == recurring_id,
            Reservation.starts_at >= game(today, 0, 0, timezone).starts_at,
        )
        .order_by(Reservation.starts_at, Reservation.id)
    )
    return Detail(_items(scope, [view], today)[0], list(games))
