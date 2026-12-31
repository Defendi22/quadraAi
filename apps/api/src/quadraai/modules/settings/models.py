from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, TimestampMixin


class TenantSettings(TimestampMixin, Base):
    __tablename__ = "tenant_settings"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    description: Mapped[str | None]
    phone: Mapped[str | None]
    whatsapp: Mapped[str | None]
    email: Mapped[str | None]
    address_line: Mapped[str | None]
    district: Mapped[str | None]
    city: Mapped[str | None]
    state: Mapped[str | None]
    postal_code: Mapped[str | None]
    latitude: Mapped[Decimal | None]
    longitude: Mapped[Decimal | None]
    social_links: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    seo_title: Mapped[str | None]
    seo_description: Mapped[str | None]
    seo_image_id: Mapped[UUID | None]
    version: Mapped[int] = mapped_column(default=1)


class TenantBranding(TimestampMixin, Base):
    __tablename__ = "tenant_branding"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    logo_media_id: Mapped[UUID | None]
    favicon_media_id: Mapped[UUID | None]
    primary_color: Mapped[str]
    secondary_color: Mapped[str]
    font_key: Mapped[str]
    template_key: Mapped[str]
    version: Mapped[int] = mapped_column(default=1)
