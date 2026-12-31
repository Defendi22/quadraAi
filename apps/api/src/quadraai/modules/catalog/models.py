from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ARRAY, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class MediaAsset(IdMixin, TimestampMixin, Base):
    __tablename__ = "media_assets"

    tenant_id: Mapped[UUID]
    storage_key: Mapped[str]
    kind: Mapped[str]
    mime_type: Mapped[str]
    size_bytes: Mapped[int]
    width: Mapped[int | None]
    height: Mapped[int | None]
    alt_text: Mapped[str] = mapped_column(default="")
    status: Mapped[str] = mapped_column(default="pending")
    rejection_reason: Mapped[str | None]
    variants: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list)
    created_by: Mapped[UUID | None]


class CatalogItem(IdMixin, TimestampMixin):
    key: Mapped[str]
    name: Mapped[str]
    icon: Mapped[str]
    is_active: Mapped[bool] = mapped_column(default=True)


class ModalityCatalog(CatalogItem, Base):
    __tablename__ = "modality_catalog"


class FacilityCatalog(CatalogItem, Base):
    __tablename__ = "facility_catalog"


class TenantItem(IdMixin, TimestampMixin):
    """O que quadras, modalidades, estrutura e serviços têm em comum."""

    tenant_id: Mapped[UUID]
    name: Mapped[str]
    description: Mapped[str | None]
    position: Mapped[int]
    version: Mapped[int] = mapped_column(default=1)


class TenantModality(TenantItem, Base):
    __tablename__ = "tenant_modalities"

    catalog_id: Mapped[UUID | None]
    icon: Mapped[str]
    media_id: Mapped[UUID | None]
    is_active: Mapped[bool] = mapped_column(default=True)


class TenantFacility(TenantItem, Base):
    __tablename__ = "tenant_facilities"

    catalog_id: Mapped[UUID | None]
    icon: Mapped[str]
    show_on_landing: Mapped[bool] = mapped_column(default=True)
    is_active: Mapped[bool] = mapped_column(default=True)


class TenantService(TenantItem, Base):
    __tablename__ = "tenant_services"

    kind: Mapped[str]
    price_mode: Mapped[str]
    price_cents: Mapped[int | None]
    availability: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    cta_action: Mapped[str]
    is_active: Mapped[bool] = mapped_column(default=True)
    archived_at: Mapped[datetime | None]


class TenantServiceMedia(Base):
    __tablename__ = "tenant_service_media"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    service_id: Mapped[UUID] = mapped_column(primary_key=True)
    media_id: Mapped[UUID] = mapped_column(primary_key=True)
    position: Mapped[int]


class Court(TenantItem, Base):
    __tablename__ = "courts"

    capacity: Mapped[int | None]
    base_price_cents: Mapped[int] = mapped_column(default=0)
    status: Mapped[str] = mapped_column(default="active")
    is_covered: Mapped[bool] = mapped_column(default=False)
    has_lighting: Mapped[bool] = mapped_column(default=False)
    features: Mapped[list[str]] = mapped_column(ARRAY(Text), default=list)
    archived_at: Mapped[datetime | None]


class CourtModality(Base):
    __tablename__ = "court_modalities"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    court_id: Mapped[UUID] = mapped_column(primary_key=True)
    modality_id: Mapped[UUID] = mapped_column(primary_key=True)


class CourtMedia(Base):
    __tablename__ = "court_media"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    court_id: Mapped[UUID] = mapped_column(primary_key=True)
    media_id: Mapped[UUID] = mapped_column(primary_key=True)
    position: Mapped[int]
