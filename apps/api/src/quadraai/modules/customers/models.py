from datetime import datetime
from uuid import UUID

from sqlalchemy import Computed
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class Customer(IdMixin, TimestampMixin, Base):
    __tablename__ = "customers"

    tenant_id: Mapped[UUID]
    name: Mapped[str]
    # Nome sem acento e em minúsculas, mantido pelo banco para a busca e a ordem da lista.
    name_key: Mapped[str] = mapped_column(Computed("search_key(name)", persisted=True))
    phone: Mapped[str | None]
    email: Mapped[str | None]
    notes: Mapped[str | None]
    marketing_consent_at: Mapped[datetime | None]
    is_blocked: Mapped[bool] = mapped_column(default=False)
    anonymized_at: Mapped[datetime | None]
    version: Mapped[int] = mapped_column(default=1)
