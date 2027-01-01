from datetime import datetime
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class TenantDomain(IdMixin, TimestampMixin, Base):
    __tablename__ = "tenant_domains"

    tenant_id: Mapped[UUID]
    hostname: Mapped[str]
    kind: Mapped[str]
    status: Mapped[str]
    is_primary: Mapped[bool] = mapped_column(default=False)
    verification_token: Mapped[str | None]
    verified_at: Mapped[datetime | None]
    last_checked_at: Mapped[datetime | None]
    last_error: Mapped[str | None]
    status_since: Mapped[datetime] = mapped_column(server_default=func.now())
    check_requested_at: Mapped[datetime | None]
    next_check_at: Mapped[datetime | None]
    pointing_error: Mapped[str | None]
    found_address: Mapped[str | None]
    certificate_starts_at: Mapped[datetime | None]
    certificate_expires_at: Mapped[datetime | None]
