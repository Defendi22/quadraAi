import datetime as dt
from uuid import UUID

from sqlalchemy import ARRAY, SmallInteger
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class OperatingSchedule(IdMixin, TimestampMixin, Base):
    """Semana de funcionamento da arena ou, com court_id, de uma quadra."""

    __tablename__ = "operating_schedules"

    tenant_id: Mapped[UUID]
    court_id: Mapped[UUID | None]
    version: Mapped[int] = mapped_column(default=1)


class OperatingHours(IdMixin, Base):
    __tablename__ = "operating_hours"

    tenant_id: Mapped[UUID]
    schedule_id: Mapped[UUID]
    weekday: Mapped[int]
    open_minute: Mapped[int]
    close_minute: Mapped[int]


class SpecialDate(IdMixin, TimestampMixin, Base):
    __tablename__ = "special_dates"

    tenant_id: Mapped[UUID]
    court_id: Mapped[UUID | None]
    date: Mapped[dt.date]
    is_closed: Mapped[bool]
    label: Mapped[str | None]


class SpecialDateHours(IdMixin, Base):
    __tablename__ = "special_date_hours"

    tenant_id: Mapped[UUID]
    special_date_id: Mapped[UUID]
    open_minute: Mapped[int]
    close_minute: Mapped[int]


class BookingRules(IdMixin, TimestampMixin, Base):
    """Sem court_id, é o padrão da arena. Com court_id, nulo significa herdar."""

    __tablename__ = "booking_rules"

    tenant_id: Mapped[UUID]
    court_id: Mapped[UUID | None]
    min_duration_minutes: Mapped[int | None]
    max_duration_minutes: Mapped[int | None]
    duration_step_minutes: Mapped[int | None]
    start_step_minutes: Mapped[int | None]
    buffer_minutes: Mapped[int | None]
    late_tolerance_minutes: Mapped[int | None]
    min_advance_minutes: Mapped[int | None]
    max_advance_days: Mapped[int | None]
    requires_approval: Mapped[bool | None]
    approval_timeout_minutes: Mapped[int | None]
    cancel_until_minutes: Mapped[int | None]
    reschedule_until_minutes: Mapped[int | None]
    max_reschedules: Mapped[int | None]
    max_open_per_customer: Mapped[int | None]
    version: Mapped[int] = mapped_column(default=1)


class PricingRule(IdMixin, TimestampMixin, Base):
    __tablename__ = "pricing_rules"

    tenant_id: Mapped[UUID]
    name: Mapped[str]
    court_id: Mapped[UUID | None]
    modality_id: Mapped[UUID | None]
    weekdays: Mapped[list[int]] = mapped_column(ARRAY(SmallInteger))
    start_minute: Mapped[int]
    end_minute: Mapped[int]
    price_cents: Mapped[int]
    valid_from: Mapped[dt.date | None]
    valid_until: Mapped[dt.date | None]
    priority: Mapped[int] = mapped_column(default=0)
    is_active: Mapped[bool] = mapped_column(default=True)
    version: Mapped[int] = mapped_column(default=1)
