import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from quadraai.core.errors import invalid
from quadraai.modules.identity.dependencies import TenantContext, require
from quadraai.modules.scheduling import hours, service
from quadraai.modules.scheduling.schemas import (
    BookingRulesFields,
    BookingRulesOutput,
    CourtRulesFields,
    CourtRulesOutput,
    CourtWeekOutput,
    CreatePricingRuleInput,
    DayOutput,
    HolidayOutput,
    OperatingHoursOutput,
    PriceDayOutput,
    PriceOutput,
    PriceSegmentOutput,
    PricingRuleOutput,
    RangeOutput,
    SimulatePriceInput,
    SpecialDateInput,
    SpecialDateOutput,
    UpdateBookingRulesInput,
    UpdateCourtRulesInput,
    UpdatePricingRuleInput,
    WeekdayRangeOutput,
    WeekInput,
    WeekOutput,
)

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["horários e preços"])

SettingsManager = Annotated[TenantContext, Depends(require("settings.manage"))]
CourtManager = Annotated[TenantContext, Depends(require("courts.manage"))]
Year = Annotated[int, Query(ge=2020, le=2100)]


# Semana -----------------------------------------------------------------------------------


def _ranges(week: hours.Week) -> list[WeekdayRangeOutput]:
    return [
        WeekdayRangeOutput(weekday=day, open_minute=r.open_minute, close_minute=r.close_minute)
        for day, items in sorted(week.items())
        for r in items
    ]


def _hours_output(ctx: TenantContext) -> OperatingHoursOutput:
    weeks = service.list_weeks(ctx.scope)
    schedule, week = weeks.pop(None)
    return OperatingHoursOutput(
        arena=WeekOutput(version=schedule.version, ranges=_ranges(week)),
        courts=[
            CourtWeekOutput(court_id=court_id, version=own.version, ranges=_ranges(ranges))
            for court_id, (own, ranges) in weeks.items()
            if court_id
        ],
    )


@router.get("/operating-hours")
def get_operating_hours(ctx: SettingsManager) -> OperatingHoursOutput:
    """Semana da arena e das quadras com horário próprio."""
    return _hours_output(ctx)


@router.put("/operating-hours")
def update_operating_hours(body: WeekInput, ctx: SettingsManager) -> OperatingHoursOutput:
    """Troca a semana da arena."""
    service.replace_week(ctx.scope, None, body)
    return _hours_output(ctx)


@router.get("/operating-hours/day")
def get_operating_day(
    ctx: SettingsManager, date: dt.date, court_id: UUID | None = None
) -> DayOutput:
    """O horário que vale em um dia e de onde ele veio."""
    if not 2000 <= date.year <= 2100:
        raise invalid(date="Escolha uma data mais próxima.")
    found = service.get_day(ctx.scope, court_id, date)
    ranges = [RangeOutput.model_validate(item) for item in found.ranges]
    return DayOutput(date=date, source=found.source, ranges=ranges)


@router.put("/operating-hours/courts/{court_id}")
def update_court_hours(
    court_id: UUID, body: WeekInput, ctx: SettingsManager
) -> OperatingHoursOutput:
    """Define a semana própria de uma quadra."""
    service.replace_week(ctx.scope, court_id, body)
    return _hours_output(ctx)


@router.delete("/operating-hours/courts/{court_id}", status_code=204)
def delete_court_hours(court_id: UUID, ctx: SettingsManager) -> None:
    """Remove a semana própria. A quadra volta a seguir a arena."""
    service.remove_court_week(ctx.scope, court_id)


# Datas especiais --------------------------------------------------------------------------


def _special_output(view: service.SpecialView) -> SpecialDateOutput:
    row, ranges = view
    return SpecialDateOutput(
        id=row.id,
        date=row.date,
        court_id=row.court_id,
        is_closed=row.is_closed,
        label=row.label,
        ranges=[RangeOutput.model_validate(item) for item in ranges],
    )


@router.get("/special-dates")
def list_special_dates(ctx: SettingsManager, year: Year) -> list[SpecialDateOutput]:
    """Datas com horário diferente em um ano."""
    found = service.list_special_dates(
        ctx.scope, start=dt.date(year, 1, 1), end=dt.date(year, 12, 31)
    )
    return [_special_output(view) for view in found]


@router.get("/special-dates/holidays")
def list_holidays(_: SettingsManager, year: Year) -> list[HolidayOutput]:
    """Feriados nacionais do ano, para sugerir datas."""
    return [HolidayOutput.model_validate(item) for item in hours.national_holidays(year)]


@router.post("/special-dates", status_code=201)
def create_special_date(body: SpecialDateInput, ctx: SettingsManager) -> SpecialDateOutput:
    """Fecha uma data ou muda o horário dela, na arena ou em uma quadra."""
    return _special_output(service.create_special_date(ctx.scope, body))


@router.delete("/special-dates/{special_date_id}", status_code=204)
def delete_special_date(special_date_id: UUID, ctx: SettingsManager) -> None:
    """Apaga a data especial. Volta a valer a semana."""
    service.delete_special_date(ctx.scope, special_date_id)


# Regras de reserva ------------------------------------------------------------------------


def _rules_output(ctx: TenantContext) -> BookingRulesOutput:
    default, exceptions = service.rule_views(ctx.scope)
    names = BookingRulesFields.model_fields
    return BookingRulesOutput(
        default=BookingRulesFields(**{name: getattr(default, name) for name in names}),
        version=default.version,
        courts=[
            CourtRulesOutput(
                court_id=row.court_id,
                version=row.version,
                overrides=CourtRulesFields(**own),
                effective=BookingRulesFields(**effective),
            )
            for row, own, effective in exceptions
            if row.court_id
        ],
    )


@router.get("/booking-rules")
def get_booking_rules(ctx: SettingsManager) -> BookingRulesOutput:
    """Regras padrão e, por quadra, o que ela muda e o resultado com a herança."""
    return _rules_output(ctx)


@router.put("/booking-rules")
def update_booking_rules(body: UpdateBookingRulesInput, ctx: SettingsManager) -> BookingRulesOutput:
    """Altera as regras padrão. As quadras acompanham o que herdam."""
    service.update_default_rules(ctx.scope, body)
    return _rules_output(ctx)


@router.put("/booking-rules/courts/{court_id}")
def update_court_rules(
    court_id: UUID, body: UpdateCourtRulesInput, ctx: SettingsManager
) -> BookingRulesOutput:
    """Define as exceções de uma quadra. Campo nulo usa o padrão da arena."""
    service.update_court_rules(ctx.scope, court_id, body)
    return _rules_output(ctx)


@router.delete("/booking-rules/courts/{court_id}", status_code=204)
def delete_court_rules(court_id: UUID, ctx: SettingsManager) -> None:
    """Remove as exceções. A quadra volta às regras padrão."""
    service.remove_court_rules(ctx.scope, court_id)


# Preços -----------------------------------------------------------------------------------


@router.get("/pricing-rules")
def list_pricing_rules(ctx: CourtManager) -> list[PricingRuleOutput]:
    """Regras de preço, da maior prioridade para a menor."""
    return [PricingRuleOutput.model_validate(r) for r in service.list_pricing_rules(ctx.scope)]


@router.post("/pricing-rules", status_code=201)
def create_pricing_rule(body: CreatePricingRuleInput, ctx: CourtManager) -> PricingRuleOutput:
    """Cria uma regra de preço por hora."""
    return PricingRuleOutput.model_validate(service.create_pricing_rule(ctx.scope, body))


@router.post("/pricing-rules/simulate")
def simulate_price(body: SimulatePriceInput, ctx: CourtManager) -> PriceOutput:
    """Calcula o preço de uma reserva com as regras salvas. Não confere disponibilidade."""
    return PriceOutput.model_validate(service.simulate_price(ctx.scope, body))


@router.get("/pricing-rules/week")
def get_price_week(
    ctx: CourtManager, court_id: UUID, start: dt.date, modality_id: UUID | None = None
) -> list[PriceDayOutput]:
    """O preço por hora em cada horário aberto de uma quadra, em sete dias."""
    if not 2020 <= start.year <= 2099:
        raise invalid(start="Escolha uma data mais próxima.")
    return [
        PriceDayOutput(date=day, segments=[PriceSegmentOutput.model_validate(s) for s in found])
        for day, found in service.price_week(ctx.scope, court_id, modality_id, start)
    ]


@router.patch("/pricing-rules/{rule_id}")
def update_pricing_rule(
    rule_id: UUID, body: UpdatePricingRuleInput, ctx: CourtManager
) -> PricingRuleOutput:
    """Altera só os campos enviados."""
    return PricingRuleOutput.model_validate(service.update_pricing_rule(ctx.scope, rule_id, body))


@router.delete("/pricing-rules/{rule_id}", status_code=204)
def delete_pricing_rule(rule_id: UUID, ctx: CourtManager) -> None:
    """Apaga uma regra de preço."""
    service.delete_pricing_rule(ctx.scope, rule_id)
