from datetime import datetime
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class NotificationSetting(TimestampMixin, Base):
    __tablename__ = "notification_settings"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(primary_key=True)
    enabled: Mapped[bool]
    hours_before: Mapped[int | None]
    note: Mapped[str | None]


class Notification(IdMixin, Base):
    __tablename__ = "notifications"

    tenant_id: Mapped[UUID]
    event: Mapped[str]
    channel: Mapped[str]
    recipient: Mapped[str]
    user_id: Mapped[UUID | None]
    reservation_id: Mapped[UUID | None]
    recurring_id: Mapped[UUID | None]
    status: Mapped[str]
    dedupe_key: Mapped[str]
    error: Mapped[str | None]
    sent_at: Mapped[datetime | None]
    read_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
