from datetime import date, datetime
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class PaymentMethod(IdMixin, TimestampMixin, Base):
    __tablename__ = "tenant_payment_methods"

    tenant_id: Mapped[UUID]
    method: Mapped[str]
    channel: Mapped[str]
    is_active: Mapped[bool]
    instructions: Mapped[str | None]
    position: Mapped[int]


class PaymentSettings(TimestampMixin, Base):
    __tablename__ = "tenant_payment_settings"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    policy: Mapped[str]
    deposit_type: Mapped[str | None]
    deposit_value: Mapped[int | None]
    require_payment_to_confirm: Mapped[bool] = mapped_column(default=False)
    payment_timeout_minutes: Mapped[int] = mapped_column(default=60)
    pix_key: Mapped[str | None]
    pix_key_type: Mapped[str | None]
    pix_holder_name: Mapped[str | None]
    version: Mapped[int] = mapped_column(default=1)


class Payment(IdMixin, Base):
    """Um lançamento de uma reserva. Depois de gravado, só pode ser cancelado."""

    __tablename__ = "payments"

    tenant_id: Mapped[UUID]
    reservation_id: Mapped[UUID]
    kind: Mapped[str]
    method: Mapped[str]
    amount_cents: Mapped[int]
    paid_on: Mapped[date]
    recorded_by: Mapped[UUID]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    voided_at: Mapped[datetime | None]
    voided_by: Mapped[UUID | None]
    void_reason: Mapped[str | None]
