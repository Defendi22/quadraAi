import datetime as dt
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, StringConstraints, model_validator

from quadraai.core.schemas import Cents, Input, Name, Output, Patch

Weekday = Annotated[int, Field(ge=0, le=6)]
StartMinute = Annotated[int, Field(ge=0, le=1439)]
EndMinute = Annotated[int, Field(ge=1, le=2880)]


class RangeInput(Input):
    """Minutos desde a meia-noite. close_minute acima de 1440 é o dia seguinte."""

    open_minute: StartMinute
    close_minute: EndMinute

    @model_validator(mode="after")
    def _forward(self) -> Self:
        if self.close_minute <= self.open_minute:
            raise ValueError("O fechamento precisa ser depois da abertura.")
        if self.close_minute - self.open_minute > 1440:
            raise ValueError("Uma faixa não pode passar de 24 horas.")
        return self


class WeekdayRangeInput(RangeInput):
    weekday: Weekday


class WeekInput(Input):
    # Zero cria a semana própria de uma quadra que ainda herda a da arena.
    version: Annotated[int, Field(ge=0)]
    ranges: Annotated[list[WeekdayRangeInput], Field(max_length=70)]


class RangeOutput(Output):
    open_minute: int
    close_minute: int


class WeekdayRangeOutput(RangeOutput):
    weekday: int


class WeekOutput(Output):
    version: int
    ranges: list[WeekdayRangeOutput]


class CourtWeekOutput(WeekOutput):
    court_id: UUID


class OperatingHoursOutput(Output):
    arena: WeekOutput
    # Só as quadras com semana própria. As demais herdam a da arena.
    courts: list[CourtWeekOutput]


class DayOutput(Output):
    """O que vale em um dia e de onde veio."""

    date: dt.date
    source: Literal["court_date", "arena_date", "court_week", "arena_week"]
    ranges: list[RangeOutput]


class SpecialDateInput(Input):
    date: dt.date
    court_id: UUID | None = None
    is_closed: bool
    label: Annotated[str, StringConstraints(max_length=80)] | None = None
    ranges: Annotated[list[RangeInput], Field(max_length=10)] = Field(default_factory=list)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.is_closed and self.ranges:
            raise ValueError("Um dia fechado não tem horários.")
        if not self.is_closed and not self.ranges:
            raise ValueError("Informe os horários ou marque o dia como fechado.")
        return self


class SpecialDateOutput(Output):
    id: UUID
    date: dt.date
    court_id: UUID | None
    is_closed: bool
    label: str | None
    ranges: list[RangeOutput]


class HolidayOutput(Output):
    date: dt.date
    name: str
    is_optional: bool


# Regras de reserva ------------------------------------------------------------------------

Duration = Annotated[int, Field(ge=15, le=1440, multiple_of=5)]
Step = Annotated[int, Field(ge=5, le=720, multiple_of=5)]
Buffer = Annotated[int, Field(ge=0, le=240)]
Advance = Annotated[int, Field(ge=0, le=43200)]
AdvanceDays = Annotated[int, Field(ge=1, le=365)]
Timeout = Annotated[int, Field(ge=5, le=10080)]
Count = Annotated[int, Field(ge=0, le=20)]
OpenCount = Annotated[int, Field(ge=1, le=50)]


class BookingRulesFields(Input):
    min_duration_minutes: Duration
    max_duration_minutes: Duration
    duration_step_minutes: Step
    start_step_minutes: Step
    buffer_minutes: Buffer
    late_tolerance_minutes: Buffer
    min_advance_minutes: Advance
    max_advance_days: AdvanceDays
    requires_approval: bool
    approval_timeout_minutes: Timeout
    cancel_until_minutes: Advance
    reschedule_until_minutes: Advance
    max_reschedules: Count
    max_open_per_customer: OpenCount


class UpdateBookingRulesInput(BookingRulesFields):
    version: Annotated[int, Field(ge=1)]


class CourtRulesFields(Input):
    """Só as exceções da quadra. Nulo ou ausente usa o padrão da arena."""

    min_duration_minutes: Duration | None = None
    max_duration_minutes: Duration | None = None
    duration_step_minutes: Step | None = None
    start_step_minutes: Step | None = None
    buffer_minutes: Buffer | None = None
    late_tolerance_minutes: Buffer | None = None
    min_advance_minutes: Advance | None = None
    max_advance_days: AdvanceDays | None = None
    requires_approval: bool | None = None
    approval_timeout_minutes: Timeout | None = None
    cancel_until_minutes: Advance | None = None
    reschedule_until_minutes: Advance | None = None
    max_reschedules: Count | None = None
    max_open_per_customer: OpenCount | None = None


class UpdateCourtRulesInput(CourtRulesFields):
    # Zero cria a primeira exceção da quadra.
    version: Annotated[int, Field(ge=0)]


class CourtRulesOutput(Output):
    court_id: UUID
    version: int
    overrides: CourtRulesFields
    effective: BookingRulesFields


class BookingRulesOutput(Output):
    default: BookingRulesFields
    version: int
    courts: list[CourtRulesOutput]


# Preços -----------------------------------------------------------------------------------

Weekdays = Annotated[list[Weekday], Field(min_length=1, max_length=7)]
Priority = Annotated[int, Field(ge=0, le=100)]


class CreatePricingRuleInput(Input):
    name: Name
    court_id: UUID | None = None
    modality_id: UUID | None = None
    weekdays: Weekdays
    start_minute: StartMinute
    end_minute: EndMinute
    price_cents: Cents
    valid_from: dt.date | None = None
    valid_until: dt.date | None = None
    priority: Priority = 0
    is_active: bool = True


class UpdatePricingRuleInput(Patch):
    clearable = frozenset({"court_id", "modality_id", "valid_from", "valid_until"})

    name: Name | None = None
    court_id: UUID | None = None
    modality_id: UUID | None = None
    weekdays: Weekdays | None = None
    start_minute: StartMinute | None = None
    end_minute: EndMinute | None = None
    price_cents: Cents | None = None
    valid_from: dt.date | None = None
    valid_until: dt.date | None = None
    priority: Priority | None = None
    is_active: bool | None = None


class PricingRuleOutput(Output):
    id: UUID
    name: str
    court_id: UUID | None
    modality_id: UUID | None
    weekdays: list[int]
    start_minute: int
    end_minute: int
    price_cents: int
    valid_from: dt.date | None
    valid_until: dt.date | None
    priority: int
    is_active: bool
    version: int


class SimulatePriceInput(Input):
    court_id: UUID
    modality_id: UUID | None = None
    starts_at: AwareDatetime
    duration_minutes: Annotated[int, Field(ge=5, le=1440)]


class PriceLineOutput(Output):
    rule_id: UUID | None
    name: str
    starts_at: dt.datetime
    ends_at: dt.datetime
    minutes: int
    price_cents: int


class PriceOutput(Output):
    total_cents: int
    lines: list[PriceLineOutput]


class PriceSegmentOutput(Output):
    """Trecho aberto com um só preço por hora. rule_id nulo é o preço base da quadra."""

    rule_id: UUID | None
    name: str
    start_minute: int
    end_minute: int
    price_cents: int


class PriceDayOutput(Output):
    date: dt.date
    # Vazio quando a quadra não abre.
    segments: list[PriceSegmentOutput]
