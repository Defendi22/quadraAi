"""Seções da página pública. Salvar já publica (ADR-019)."""

from collections.abc import Sequence
from typing import Any, cast
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from quadraai.core.errors import ApiError, describe, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.catalog import media
from quadraai.modules.landing.content import (
    CONTENT_TYPES,
    CONTENT_VERSION,
    SECTION_TYPES,
    VARIANTS,
    SectionType,
    image_ids,
)
from quadraai.modules.landing.models import LandingSection, LandingSectionMedia
from quadraai.modules.landing.schemas import UpdateSectionInput
from quadraai.modules.platform.models import Tenant
from quadraai.modules.settings import entitlements
from quadraai.modules.settings import service as settings
from quadraai.modules.settings.changes import check_version, edit, lock_tenant, record


def seed_sections(db: Session, tenant_id: UUID) -> None:
    """Todas ligadas: uma seção sem conteúdo não aparece, então nada fica vazio na página."""
    db.add_all(
        LandingSection(
            tenant_id=tenant_id, type=kind, position=position, content_version=CONTENT_VERSION
        )
        for position, kind in enumerate(SECTION_TYPES)
    )


def list_sections(scope: Scope) -> list[LandingSection]:
    return list(
        scope.db.scalars(
            select(LandingSection)
            .where(LandingSection.tenant_id == scope.tenant_id)
            .order_by(LandingSection.position)
            .execution_options(populate_existing=True)
        )
    )


def valid_content(kind: SectionType, content: dict[str, Any]) -> dict[str, Any]:
    try:
        parsed = CONTENT_TYPES[kind].model_validate(content)
    except ValidationError as error:
        raise invalid(**describe(error.errors(), prefix="content")) from error
    # Só o que a arena mudou. Os padrões continuam vindo do esquema.
    return parsed.model_dump(mode="json", exclude_defaults=True)


def update_section(scope: Scope, section_id: UUID, data: UpdateSectionInput) -> LandingSection:
    lock_tenant(scope)
    row = scope.db.scalar(
        select(LandingSection)
        .where(LandingSection.tenant_id == scope.tenant_id, LandingSection.id == section_id)
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise not_found()
    check_version(row.version, data.version)
    kind = cast(SectionType, row.type)
    values = data.values()
    if data.variant is not None and data.variant not in VARIANTS[kind]:
        raise invalid(variant="Escolha um layout da lista.")
    if data.content is not None:
        values["content"] = valid_content(kind, data.content)
        values["content_version"] = CONTENT_VERSION
        images = image_ids(values["content"])
        media.require_ready(scope, {"content.image_ids": images})
        _link_images(scope, row.id, images)
    edit(
        scope, row, values, version=data.version,
        action="section.updated", entity_type="landing_section", entity_id=row.id,
    )  # fmt: skip
    return row


def set_published(scope: Scope, published: bool) -> Tenant:
    """Põe a página no ar ou a tira. Repetir a chamada não muda nada."""
    lock_tenant(scope)
    tenant = settings.get_settings(scope)[0]
    if (tenant.published_at is not None) == published:
        return tenant
    if published and not entitlements.setup_facts(scope.db, scope.tenant_id)["contact_and_city"]:
        raise ApiError(
            422, "page_not_ready",
            "Preencha a cidade e um WhatsApp ou telefone em Configurações antes de publicar.",
        )  # fmt: skip
    # O relógio é o do banco, igual para todos os processos.
    tenant.published_at = scope.db.scalar(select(func.now())) if published else None
    record(scope, "page.published" if published else "page.unpublished", "landing")
    return tenant


def _link_images(scope: Scope, section_id: UUID, images: Sequence[UUID]) -> None:
    scope.db.execute(
        delete(LandingSectionMedia).where(
            LandingSectionMedia.tenant_id == scope.tenant_id,
            LandingSectionMedia.section_id == section_id,
        )
    )
    scope.db.add_all(
        LandingSectionMedia(tenant_id=scope.tenant_id, section_id=section_id, media_id=media_id)
        for media_id in images
    )


def reorder_sections(scope: Scope, ids: Sequence[UUID]) -> list[LandingSection]:
    lock_tenant(scope)
    rows = {row.id: row for row in list_sections(scope)}
    if len(set(ids)) != len(ids) or set(ids) != set(rows):
        raise ApiError(
            409, "version_conflict", "A lista mudou. Atualize a página e ordene de novo."
        )
    before = [row.type for row in rows.values()]
    after = [rows[item].type for item in ids]
    if before != after:
        for position, item in enumerate(ids):
            rows[item].position = position
        record(scope, "sections.reordered", "landing_section", changes={"order": [before, after]})
    return list_sections(scope)
