from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.dialects.postgresql import JSONB, TSTZRANGE, Range
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class Reservation(IdMixin, TimestampMixin, Base):
    __tablename__ = "reservations"

    tenant_id: Mapped[UUID]
    code: Mapped[str]
    court_id: Mapped[UUID]
    modality_id: Mapped[UUID]
    customer_id: Mapped[UUID]
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime]
    buffer_minutes: Mapped[int]
    status: Mapped[str]
    source: Mapped[str]
    total_cents: Mapped[int]
    price_breakdown: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    policy_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB)
    deposit_cents: Mapped[int]
    payment_method_key: Mapped[str | None]
    expires_at: Mapped[datetime | None]
    access_token_hash: Mapped[str | None]
    access_token_encrypted: Mapped[str | None]
    reschedule_count: Mapped[int] = mapped_column(default=0)
    # O e-mail digitado na página, quando não é o do cadastro.
    contact_email: Mapped[str | None]
    customer_notes: Mapped[str | None]
    internal_notes: Mapped[str | None]
    cancelled_at: Mapped[datetime | None]
    cancelled_by_kind: Mapped[str | None]
    cancel_reason: Mapped[str | None]
    account_closed_at: Mapped[datetime | None]
    recurring_id: Mapped[UUID | None]
    recurring_on: Mapped[date | None]
    version: Mapped[int] = mapped_column(default=1)


class StatusChange(IdMixin, Base):
    __tablename__ = "reservation_status_history"

    tenant_id: Mapped[UUID]
    reservation_id: Mapped[UUID]
    from_status: Mapped[str | None]
    to_status: Mapped[str]
    previous_period: Mapped[Range[datetime] | None] = mapped_column(TSTZRANGE)
    previous_court_id: Mapped[UUID | None]
    actor_kind: Mapped[str]
    actor_user_id: Mapped[UUID | None]
    reason: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class RecurringReservation(IdMixin, TimestampMixin, Base):
    """Horário fixo semanal. Cada jogo dele é uma reserva comum."""

    __tablename__ = "recurring_reservations"

    tenant_id: Mapped[UUID]
    court_id: Mapped[UUID]
    modality_id: Mapped[UUID]
    customer_id: Mapped[UUID]
    starts_on: Mapped[date]
    ends_on: Mapped[date | None]
    start_minute: Mapped[int]
    duration_minutes: Mapped[int]
    price_cents: Mapped[int]
    price_breakdown: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    generated_until: Mapped[date]
    created_by: Mapped[UUID | None]
    ended_at: Mapped[datetime | None]


class RecurringSkip(Base):
    __tablename__ = "recurring_skips"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    recurring_id: Mapped[UUID] = mapped_column(primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    reason: Mapped[str]
    seen: Mapped[bool]


class BlockedPeriod(IdMixin, Base):
    __tablename__ = "blocked_periods"

    tenant_id: Mapped[UUID]
    court_id: Mapped[UUID]
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime]
    reason: Mapped[str]
    created_by: Mapped[UUID | None]
    removed_at: Mapped[datetime | None]


class CourtAllocation(IdMixin, Base):
    """O que ocupa uma quadra. A constraint de exclusão fica aqui (ADR-005)."""

    __tablename__ = "court_allocations"

    tenant_id: Mapped[UUID]
    court_id: Mapped[UUID]
    reservation_id: Mapped[UUID | None]
    blocked_period_id: Mapped[UUID | None]
    period: Mapped[Range[datetime]] = mapped_column(TSTZRANGE)
