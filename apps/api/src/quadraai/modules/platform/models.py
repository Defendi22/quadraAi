from datetime import date, datetime
from uuid import UUID

from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class Tenant(IdMixin, TimestampMixin, Base):
    __tablename__ = "tenants"

    slug: Mapped[str]
    name: Mapped[str]
    legal_name: Mapped[str | None]
    document: Mapped[str | None]
    status: Mapped[str] = mapped_column(default="active")
    timezone: Mapped[str]
    published_at: Mapped[datetime | None]
    config_version: Mapped[int] = mapped_column(default=1)


class Plan(IdMixin, TimestampMixin, Base):
    __tablename__ = "plans"

    code: Mapped[str]
    name: Mapped[str]
    description: Mapped[str]
    price_cents: Mapped[int | None]
    is_active: Mapped[bool] = mapped_column(default=True)
    position: Mapped[int]
    version: Mapped[int] = mapped_column(default=1)


class Module(Base):
    __tablename__ = "modules"

    key: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]
    description: Mapped[str]
    is_core: Mapped[bool]
    depends_on: Mapped[str | None]


class PlanModule(Base):
    __tablename__ = "plan_modules"

    plan_id: Mapped[UUID] = mapped_column(primary_key=True)
    module_key: Mapped[str] = mapped_column(primary_key=True)


class Subscription(IdMixin, TimestampMixin, Base):
    __tablename__ = "subscriptions"

    tenant_id: Mapped[UUID]
    plan_id: Mapped[UUID]
    status: Mapped[str]
    contracted_price_cents: Mapped[int | None]
    current_period_end: Mapped[date | None]
    trial_ends_on: Mapped[date | None]
    # Só o console lê: a API das arenas nem tem privilégio na coluna.
    internal_note: Mapped[str | None] = mapped_column(deferred=True)
    version: Mapped[int] = mapped_column(default=1)


class TenantModule(TimestampMixin, Base):
    __tablename__ = "tenant_modules"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    module_key: Mapped[str] = mapped_column(primary_key=True)
    enabled: Mapped[bool]
    updated_by: Mapped[UUID | None]


class PlanLimit(Base):
    __tablename__ = "plan_limits"

    plan_id: Mapped[UUID] = mapped_column(primary_key=True)
    limit_key: Mapped[str] = mapped_column(primary_key=True)
    limit_value: Mapped[int | None]


class TenantFeature(IdMixin, TimestampMixin, Base):
    """Exceção dada pela plataforma a um módulo ou a um limite."""

    __tablename__ = "tenant_features"

    tenant_id: Mapped[UUID]
    module_key: Mapped[str | None]
    limit_key: Mapped[str | None]
    effect: Mapped[str | None]
    limit_value: Mapped[int | None]
    expires_at: Mapped[datetime | None]
    reason: Mapped[str]
    created_by: Mapped[UUID]
