from datetime import datetime
from uuid import UUID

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
