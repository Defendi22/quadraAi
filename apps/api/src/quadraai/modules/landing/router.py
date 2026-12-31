from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends

from quadraai.modules.identity.dependencies import TenantContext, require
from quadraai.modules.landing import service
from quadraai.modules.landing.content import CONTENT_TYPES, VARIANTS
from quadraai.modules.landing.models import LandingSection
from quadraai.modules.landing.schemas import (
    SectionContents,
    SectionOrderInput,
    SectionOutput,
    SectionsOutput,
    SeoOutput,
    UpdateSectionInput,
    UpdateSeoInput,
)
from quadraai.modules.settings import service as settings

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}/landing", tags=["página pública"])

LandingManager = Annotated[TenantContext, Depends(require("landing.manage"))]


def _section_output(row: LandingSection) -> SectionOutput:
    variants = {str(kind): list(options) for kind, options in VARIANTS.items()}
    return SectionOutput(
        id=row.id,
        type=row.type,
        enabled=row.enabled,
        position=row.position,
        variant=row.variant,
        variants=variants[row.type],
        content=row.content,
        version=row.version,
    )


@router.get("/sections")
def list_sections(ctx: LandingManager) -> SectionsOutput:
    """Seções da página, em ordem, e o formato de conteúdo de cada tipo."""
    return SectionsOutput(
        items=[_section_output(row) for row in service.list_sections(ctx.scope)],
        defaults=SectionContents.model_validate({k: t() for k, t in CONTENT_TYPES.items()}),
    )


@router.put("/sections/order")
def reorder_sections(body: SectionOrderInput, ctx: LandingManager) -> list[SectionOutput]:
    """Ordena as seções da página."""
    return [_section_output(row) for row in service.reorder_sections(ctx.scope, body.ids)]


@router.patch("/sections/{section_id}")
def update_section(
    section_id: UUID, body: UpdateSectionInput, ctx: LandingManager
) -> SectionOutput:
    """Altera conteúdo, layout ou visibilidade. O conteúdo é conferido pelo tipo da seção."""
    return _section_output(service.update_section(ctx.scope, section_id, body))


@router.get("/seo")
def get_seo(ctx: LandingManager) -> SeoOutput:
    """Título, descrição e imagem usados em buscas e links."""
    return SeoOutput.model_validate(settings.get_seo(ctx.scope))


@router.put("/seo")
def update_seo(body: UpdateSeoInput, ctx: LandingManager) -> SeoOutput:
    """Altera os textos de busca. Divide a versão com os dados da arena."""
    values = body.model_dump(exclude={"version"})
    return SeoOutput.model_validate(settings.update_seo(ctx.scope, values, body.version))
