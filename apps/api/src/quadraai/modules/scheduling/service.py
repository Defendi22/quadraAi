"""Horários, datas especiais, regras de reserva e preços."""

from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid7
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.catalog import service as catalog
from quadraai.modules.platform.models import Tenant
from quadraai.modules.scheduling import availability, hours, pricing, rules
from quadraai.modules.scheduling.models import (
    BookingRules,
    OperatingHours,
    OperatingSchedule,
    PricingRule,
    SpecialDate,
    SpecialDateHours,
)
from quadraai.modules.scheduling.schemas import (
    CreatePricingRuleInput,
    SimulatePriceInput,
    SpecialDateInput,
    UpdateBookingRulesInput,
    UpdateCourtRulesInput,
    UpdatePricingRuleInput,
    WeekInput,
)
from quadraai.modules.settings.changes import check_version, diff, edit, lock_tenant, record

_WEEKDAYS = ("domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado")
_MAX_RULES = 200


def seed_schedule(db: Session, tenant_id: UUID) -> None:
    """Todos os dias, das 08:00 às 22:00, com as regras padrão."""
    schedule = OperatingSchedule(id=uuid7(), tenant_id=tenant_id)
    db.add(schedule)
    db.add(BookingRules(tenant_id=tenant_id, **rules.DEFAULT_RULES))
    db.flush()
    db.add_all(
        OperatingHours(
            tenant_id=tenant_id, schedule_id=schedule.id, weekday=weekday,
            open_minute=8 * 60, close_minute=22 * 60,
        )
        for weekday in range(7)
    )  # fmt: skip


# Semana -----------------------------------------------------------------------------------

type WeekView = tuple[OperatingSchedule, dict[int, tuple[hours.Range, ...]]]


def list_weeks(scope: Scope) -> dict[UUID | None, WeekView]:
    """Semanas por quadra. A chave None é a da arena."""
    found: dict[UUID, dict[int, list[hours.Range]]] = defaultdict(lambda: defaultdict(list))
    for row in scope.db.scalars(
        select(OperatingHours)
        .where(OperatingHours.tenant_id == scope.tenant_id)
        .order_by(OperatingHours.weekday, OperatingHours.open_minute)
    ):
        found[row.schedule_id][row.weekday].append(hours.Range(row.open_minute, row.close_minute))
    schedules = scope.db.scalars(
        select(OperatingSchedule)
        .where(
            OperatingSchedule.tenant_id == scope.tenant_id,
            catalog.court_in_use(OperatingSchedule.court_id),
        )
        .order_by(OperatingSchedule.id)
        .execution_options(populate_existing=True)
    )
    return {
        schedule.court_id: (
            schedule, {day: tuple(items) for day, items in found[schedule.id].items()}
        )
        for schedule in schedules
    }  # fmt: skip


def _as_text(week: hours.Week) -> dict[str, list[str]]:
    """Formato legível para a auditoria: {"sexta": ["14:00-01:00"]}."""

    def clock(minute: int) -> str:
        return f"{minute // 60 % 24:02}:{minute % 60:02}"

    return {
        _WEEKDAYS[day]: [f"{clock(r.open_minute)}-{clock(r.close_minute)}" for r in sorted(ranges)]
        for day, ranges in sorted(week.items())
    }


def replace_week(scope: Scope, court_id: UUID | None, data: WeekInput) -> None:
    lock_tenant(scope)
    if court_id:
        catalog.get_court(scope, court_id)
    grouped: dict[int, list[hours.Range]] = defaultdict(list)
    for item in data.ranges:
        grouped[item.weekday].append(hours.Range(item.open_minute, item.close_minute))
    week = {day: tuple(sorted(items)) for day, items in grouped.items()}
    conflict = hours.overlapping_weekday(week)
    if conflict is not None:
        raise invalid(ranges=f"Há horários sobrepostos em {_WEEKDAYS[conflict]}.")

    schedule, before = list_weeks(scope).get(court_id, (None, {}))
    check_version(schedule.version if schedule else 0, data.version)
    if schedule and before == week:
        return
    if schedule is None:
        schedule = OperatingSchedule(id=uuid7(), tenant_id=scope.tenant_id, court_id=court_id)
        scope.db.add(schedule)
    else:
        schedule.version += 1
    scope.db.flush()
    scope.db.execute(
        delete(OperatingHours).where(
            OperatingHours.tenant_id == scope.tenant_id, OperatingHours.schedule_id == schedule.id
        )
    )
    scope.db.add_all(
        OperatingHours(
            tenant_id=scope.tenant_id, schedule_id=schedule.id, weekday=day,
            open_minute=item.open_minute, close_minute=item.close_minute,
        )
        for day, items in week.items()
        for item in items
    )  # fmt: skip
    record(
        scope, "hours.updated", "operating_hours", court_id,
        diff(_as_text(before), {day: [] for day in _as_text(before)} | _as_text(week)),
    )  # fmt: skip


def remove_court_week(scope: Scope, court_id: UUID) -> None:
    """A quadra volta a seguir o horário da arena."""
    lock_tenant(scope)
    catalog.get_court(scope, court_id)
    removed = scope.db.scalar(
        delete(OperatingSchedule)
        .where(
            OperatingSchedule.tenant_id == scope.tenant_id, OperatingSchedule.court_id == court_id
        )
        .returning(OperatingSchedule.id)
    )
    if removed is None:
        raise not_found()
    record(scope, "hours.inherited", "operating_hours", court_id)


# Datas especiais --------------------------------------------------------------------------

type SpecialView = tuple[SpecialDate, list[hours.Range]]


def list_special_dates(scope: Scope, *, start: date, end: date) -> list[SpecialView]:
    rows = scope.db.scalars(
        select(SpecialDate)
        .where(
            SpecialDate.tenant_id == scope.tenant_id,
            SpecialDate.date >= start,
            SpecialDate.date <= end,
            catalog.court_in_use(SpecialDate.court_id),
        )
        .order_by(SpecialDate.date, SpecialDate.court_id.nulls_first())
    ).all()
    ranges: dict[UUID, list[hours.Range]] = defaultdict(list)
    for item in scope.db.scalars(
        select(SpecialDateHours)
        .where(
            SpecialDateHours.tenant_id == scope.tenant_id,
            SpecialDateHours.special_date_id.in_([row.id for row in rows]),
        )
        .order_by(SpecialDateHours.open_minute)
    ):
        ranges[item.special_date_id].append(hours.Range(item.open_minute, item.close_minute))
    return [(row, ranges[row.id]) for row in rows]


def create_special_date(scope: Scope, data: SpecialDateInput) -> SpecialView:
    lock_tenant(scope)
    catalog.require_court(scope, data.court_id)
    ranges = sorted(hours.Range(r.open_minute, r.close_minute) for r in data.ranges)
    if hours.has_overlap(ranges):
        raise invalid(ranges="Há horários sobrepostos.")
    row = SpecialDate(
        id=uuid7(), tenant_id=scope.tenant_id, court_id=data.court_id, date=data.date,
        is_closed=data.is_closed, label=data.label,
    )  # fmt: skip
    scope.db.add(row)
    try:
        scope.db.flush()
    except IntegrityError as error:
        message = "Esta data já tem um horário especial. Apague o atual para criar outro."
        raise ApiError(409, "date_taken", message, fields={"date": message}) from error
    scope.db.add_all(
        SpecialDateHours(
            tenant_id=scope.tenant_id, special_date_id=row.id,
            open_minute=item.open_minute, close_minute=item.close_minute,
        )
        for item in ranges
    )  # fmt: skip
    label = {"date": [None, data.date.isoformat()], "is_closed": [None, data.is_closed]}
    record(scope, "special_date.created", "special_date", row.id, label)
    return row, ranges


def delete_special_date(scope: Scope, special_date_id: UUID) -> None:
    lock_tenant(scope)
    row = scope.db.scalar(
        select(SpecialDate).where(
            SpecialDate.tenant_id == scope.tenant_id, SpecialDate.id == special_date_id
        )
    )
    if row is None:
        raise not_found()
    scope.db.delete(row)
    changes = {"date": [row.date.isoformat(), None]}
    record(scope, "special_date.deleted", "special_date", row.id, changes)


def load_calendar(scope: Scope, court_id: UUID | None, start: date, end: date) -> hours.Calendar:
    """Reúne o que define o funcionamento de uma quadra no período, com a véspera."""
    return _calendars(scope, [court_id], start, end)[court_id]


def _calendars[K: UUID | None](
    scope: Scope, court_ids: Iterable[K], start: date, end: date
) -> dict[K, hours.Calendar]:
    weeks = list_weeks(scope)
    # O dia seguinte entra por causa do jogo que atravessa a meia-noite.
    specials = list_special_dates(
        scope, start=start - timedelta(days=1), end=end + timedelta(days=1)
    )

    def dates(owner: UUID | None) -> dict[date, hours.Special]:
        return {
            row.date: hours.Special(tuple(ranges)) for row, ranges in specials
            if row.court_id == owner
        }  # fmt: skip

    arena_dates = dates(None)
    return {
        court_id: hours.Calendar(
            arena_week=weeks[None][1],
            court_week=weeks[court_id][1] if court_id in weeks and court_id else None,
            arena_dates=arena_dates,
            court_dates=dates(court_id) if court_id else {},
        )
        for court_id in court_ids
    }


def get_day(scope: Scope, court_id: UUID | None, day: date) -> hours.DaySchedule:
    catalog.require_court(scope, court_id)
    return hours.day_schedule(load_calendar(scope, court_id, day, day), day)


# Regras de reserva ------------------------------------------------------------------------


def _values(row: BookingRules) -> dict[str, Any]:
    return {key: getattr(row, key) for key in rules.DEFAULT_RULES}


def list_rules(scope: Scope) -> dict[UUID | None, BookingRules]:
    """Regras por quadra. A chave None é o padrão da arena."""
    found = scope.db.scalars(
        select(BookingRules)
        .where(
            BookingRules.tenant_id == scope.tenant_id,
            catalog.court_in_use(BookingRules.court_id),
        )
        .order_by(BookingRules.id)
        .execution_options(populate_existing=True)
    )
    return {row.court_id: row for row in found}


def rule_views(
    scope: Scope,
) -> tuple[BookingRules, list[tuple[BookingRules, rules.Rules, rules.Rules]]]:
    """O padrão e, para cada exceção: a linha, o que ela muda e o resultado com a herança."""
    found = list_rules(scope)
    default = found.pop(None)
    base = _values(default)
    return default, [
        (row, _values(row), rules.effective(base, _values(row))) for row in found.values()
    ]


def update_default_rules(scope: Scope, data: UpdateBookingRulesInput) -> None:
    lock_tenant(scope)
    values = data.model_dump(exclude={"version"})
    if errors := rules.problems(values):
        raise invalid(**errors)
    default, exceptions = rule_views(scope)
    check_version(default.version, data.version)
    # Mudar o padrão pode quebrar uma quadra que herda só parte dele.
    broken = {
        row.court_id: found
        for row, own, _ in exceptions
        if row.court_id and (found := rules.problems(rules.effective(values, own)))
    }
    if broken:
        court_id, errors = next(iter(broken.items()))
        name = catalog.get_court(scope, court_id)[0].name
        raise invalid(**{key: f"{name}: {message}" for key, message in errors.items()})
    edit(
        scope, default, values, version=data.version,
        action="booking_rules.updated", entity_type="booking_rules",
    )  # fmt: skip


def update_court_rules(scope: Scope, court_id: UUID, data: UpdateCourtRulesInput) -> None:
    lock_tenant(scope)
    catalog.get_court(scope, court_id)
    found = list_rules(scope)
    values = data.model_dump(exclude={"version"})
    if errors := rules.problems(rules.effective(_values(found[None]), values)):
        raise invalid(**errors)
    row = found.get(court_id)
    check_version(row.version if row else 0, data.version)
    if row:
        edit(
            scope, row, values, version=data.version,
            action="booking_rules.updated", entity_type="booking_rules", entity_id=court_id,
        )  # fmt: skip
        return
    scope.db.add(BookingRules(tenant_id=scope.tenant_id, court_id=court_id, **values))
    record(scope, "booking_rules.updated", "booking_rules", court_id, diff({}, values))


def remove_court_rules(scope: Scope, court_id: UUID) -> None:
    lock_tenant(scope)
    catalog.get_court(scope, court_id)
    row = list_rules(scope).get(court_id)
    if row is None:
        raise not_found()
    scope.db.delete(row)
    record(scope, "booking_rules.inherited", "booking_rules", court_id)


# Preços -----------------------------------------------------------------------------------


def list_pricing_rules(scope: Scope) -> list[PricingRule]:
    return list(
        scope.db.scalars(
            select(PricingRule)
            .where(
                PricingRule.tenant_id == scope.tenant_id,
                catalog.court_in_use(PricingRule.court_id),
            )
            .order_by(PricingRule.priority.desc(), PricingRule.id.desc())
        )
    )


def _pricing_rule(scope: Scope, rule_id: UUID) -> PricingRule:
    row = scope.db.scalar(
        select(PricingRule)
        .where(PricingRule.tenant_id == scope.tenant_id, PricingRule.id == rule_id)
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise not_found()
    return row


def _check_pricing(scope: Scope, values: Mapping[str, Any]) -> None:
    catalog.require_court(scope, values["court_id"])
    catalog.require_modality(scope, values["modality_id"])
    if not 0 < values["end_minute"] - values["start_minute"] <= hours.DAY:
        raise invalid(end_minute="O fim precisa ser depois do início, em até 24 horas.")
    start, end = values["valid_from"], values["valid_until"]
    if start and end and end < start:
        raise invalid(valid_until="O fim da vigência precisa ser depois do início.")


def _weekdays(days: Iterable[int]) -> list[int]:
    return sorted(set(days))


def create_pricing_rule(scope: Scope, data: CreatePricingRuleInput) -> PricingRule:
    lock_tenant(scope)
    values = data.model_dump() | {"weekdays": _weekdays(data.weekdays)}
    _check_pricing(scope, values)
    if len(list_pricing_rules(scope)) >= _MAX_RULES:
        raise ApiError(409, "too_many_items", "Esta lista chegou ao tamanho máximo.")
    row = PricingRule(id=uuid7(), tenant_id=scope.tenant_id, **values)
    scope.db.add(row)
    changes = {"name": [None, row.name], "price_cents": [None, row.price_cents]}
    record(scope, "pricing_rule.created", "pricing_rule", row.id, changes)
    return row


def update_pricing_rule(scope: Scope, rule_id: UUID, data: UpdatePricingRuleInput) -> PricingRule:
    lock_tenant(scope)
    row = _pricing_rule(scope, rule_id)
    values = data.values()
    if "weekdays" in values:
        values["weekdays"] = _weekdays(values["weekdays"])
    names = ("court_id", "modality_id", "start_minute", "end_minute", "valid_from", "valid_until")
    _check_pricing(scope, {name: getattr(row, name) for name in names} | values)
    edit(
        scope, row, values, version=data.version,
        action="pricing_rule.updated", entity_type="pricing_rule", entity_id=row.id,
    )  # fmt: skip
    return row


def delete_pricing_rule(scope: Scope, rule_id: UUID) -> None:
    lock_tenant(scope)
    row = _pricing_rule(scope, rule_id)
    scope.db.delete(row)
    changes = {"name": [row.name, None], "price_cents": [row.price_cents, None]}
    record(scope, "pricing_rule.deleted", "pricing_rule", row.id, changes)


def simulate_price(scope: Scope, data: SimulatePriceInput) -> pricing.Price:
    """Calcula com as regras salvas e ativas. Não confere disponibilidade."""
    catalog.require_court(scope, data.court_id)
    catalog.require_modality(scope, data.modality_id)
    court = catalog.get_court(scope, data.court_id)[0]
    starts_at = data.starts_at.astimezone(UTC)
    if not datetime(2020, 1, 1, tzinfo=UTC) < starts_at < datetime(2100, 1, 1, tzinfo=UTC):
        raise invalid(starts_at="Escolha uma data mais próxima.")
    return pricing.calculate(
        starts_at=starts_at,
        ends_at=starts_at + timedelta(minutes=data.duration_minutes),
        timezone=get_timezone(scope),
        base_price_cents=court.base_price_cents,
        rules=_active_rules(scope),
        court_id=court.id,
        modality_id=data.modality_id,
    )


def price_week(
    scope: Scope, court_id: UUID, modality_id: UUID | None, start: date
) -> list[tuple[date, list[pricing.Segment]]]:
    """O preço por hora em cada horário aberto de sete dias."""
    catalog.require_court(scope, court_id)
    catalog.require_modality(scope, modality_id)
    court = catalog.get_court(scope, court_id)[0]
    timezone, rules = get_timezone(scope), _active_rules(scope)
    days = [start + timedelta(days=offset) for offset in range(7)]
    calendar = load_calendar(scope, court_id, days[0], days[-1])
    return [
        (
            day,
            [
                segment
                for opening in hours.day_schedule(calendar, day).ranges
                for segment in pricing.segments(
                    day, opening, timezone=timezone, base_price_cents=court.base_price_cents,
                    rules=rules, court_id=court.id, modality_id=modality_id,
                )
            ],
        )
        for day in days
    ]  # fmt: skip


type WeekPrices = dict[int, list[pricing.Segment]]


def typical_prices(
    scope: Scope, base_prices: Mapping[UUID, int]
) -> dict[tuple[UUID, UUID | None], WeekPrices]:
    """Preços de uma semana comum, sem datas especiais, por quadra e modalidade.

    Recebe o preço base de cada quadra. A chave com modalidade nula vale para todas as que não
    têm uma regra só delas.
    """
    timezone, rules, weeks = get_timezone(scope), _active_rules(scope), list_weeks(scope)
    today = datetime.now(timezone).date()
    days = [today + timedelta(days=offset) for offset in range(7)]
    own_price = {rule.modality_id for rule in rules} | {None}
    return {
        (court_id, modality_id): {
            hours.weekday_of(day): [
                segment
                for opening in weeks[court_id if court_id in weeks else None][1].get(
                    hours.weekday_of(day), ()
                )
                for segment in pricing.segments(
                    day, opening, timezone=timezone, base_price_cents=base_price_cents,
                    rules=rules, court_id=court_id, modality_id=modality_id,
                )
            ]
            for day in days
        }
        for court_id, base_price_cents in base_prices.items()
        for modality_id in own_price
    }  # fmt: skip


# Visão para reservar ----------------------------------------------------------------------


@dataclass(frozen=True)
class CourtPlan:
    """O que decide se e por quanto uma quadra pode ser reservada."""

    id: UUID
    name: str
    status: str
    base_price_cents: int
    modality_ids: frozenset[UUID]
    rules: rules.Rules
    calendar: hours.Calendar


@dataclass(frozen=True)
class Plan:
    timezone: ZoneInfo
    # Na ordem escolhida pela arena.
    courts: dict[UUID, CourtPlan]
    price_rules: list[pricing.PriceRule]

    def price(
        self, court: CourtPlan, modality_id: UUID, period: availability.Period
    ) -> pricing.Price:
        return pricing.calculate(
            starts_at=period.starts_at,
            ends_at=period.ends_at,
            timezone=self.timezone,
            base_price_cents=court.base_price_cents,
            rules=self.price_rules,
            court_id=court.id,
            modality_id=modality_id,
        )

    def opened(self, court: CourtPlan, first: date, last: date) -> list[availability.Period]:
        return availability.open_periods(court.calendar, first, last, self.timezone)


def load_plan(
    scope: Scope, first: date, last: date, court_ids: Collection[UUID] | None = None
) -> Plan:
    """Tudo que a reserva precisa destes dias, em um número fixo de consultas."""
    courts = [
        (row, modalities)
        for row, modalities, _ in catalog.list_courts(scope)
        if court_ids is None or row.id in court_ids
    ]
    found = list_rules(scope)
    default = _values(found[None])
    calendars = _calendars(scope, [row.id for row, _ in courts], first, last)
    return Plan(
        timezone=get_timezone(scope),
        courts={
            row.id: CourtPlan(
                id=row.id,
                name=row.name,
                status=row.status,
                base_price_cents=row.base_price_cents,
                modality_ids=frozenset(modalities),
                rules=rules.effective(default, _values(found[row.id]) if row.id in found else None),
                calendar=calendars[row.id],
            )
            for row, modalities in courts
        },
        price_rules=_active_rules(scope),
    )


def get_timezone(scope: Scope) -> ZoneInfo:
    return ZoneInfo(
        scope.db.scalars(select(Tenant.timezone).where(Tenant.id == scope.tenant_id)).one()
    )


def _active_rules(scope: Scope) -> list[pricing.PriceRule]:
    return [_as_price_rule(row) for row in list_pricing_rules(scope) if row.is_active]


def _as_price_rule(row: PricingRule) -> pricing.PriceRule:
    return pricing.PriceRule(
        id=row.id,
        name=row.name,
        price_cents=row.price_cents,
        weekdays=frozenset(row.weekdays),
        start_minute=row.start_minute,
        end_minute=row.end_minute,
        court_id=row.court_id,
        modality_id=row.modality_id,
        valid_from=row.valid_from,
        valid_until=row.valid_until,
        priority=row.priority,
    )
