from typing import Any
from uuid import UUID

from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class LandingSection(IdMixin, TimestampMixin, Base):
    __tablename__ = "tenant_landing_sections"

    tenant_id: Mapped[UUID]
    type: Mapped[str]
    enabled: Mapped[bool] = mapped_column(default=True)
    position: Mapped[int]
    variant: Mapped[str] = mapped_column(default="default")
    content: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    content_version: Mapped[int] = mapped_column(default=1)
    version: Mapped[int] = mapped_column(default=1)


class LandingSectionMedia(Base):
    """Imagens citadas em content, para o banco proteger as que estão em uso."""

    __tablename__ = "tenant_landing_section_media"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    section_id: Mapped[UUID] = mapped_column(primary_key=True)
    media_id: Mapped[UUID] = mapped_column(primary_key=True)
