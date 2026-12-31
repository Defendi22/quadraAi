from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response

from quadraai.modules.identity.dependencies import TenantContext, require
from quadraai.modules.landing import page, service, site
from quadraai.modules.landing.content import CONTENT_TYPES, DEFAULT_TITLES, VARIANTS
from quadraai.modules.landing.models import LandingSection
from quadraai.modules.landing.page_schemas import (
    PreviewInput,
    PreviewOutput,
    PublicationOutput,
    PublicSiteOutput,
)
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

public_router = APIRouter(prefix="/api/public", tags=["público"])

LandingManager = Annotated[TenantContext, Depends(require("landing.manage"))]


def _section_output(row: LandingSection, arena_name: str) -> SectionOutput:
    variants = {str(kind): list(options) for kind, options in VARIANTS.items()}
    titles = {str(kind): title for kind, title in DEFAULT_TITLES.items()}
    return SectionOutput(
        id=row.id,
        type=row.type,
        default_title=titles[row.type] or arena_name,
        enabled=row.enabled,
        position=row.position,
        variant=row.variant,
        variants=variants[row.type],
        content=row.content,
        version=row.version,
    )


def _sections_output(ctx: TenantContext, rows: list[LandingSection]) -> list[SectionOutput]:
    name = settings.get_settings(ctx.scope)[0].name
    return [_section_output(row, name) for row in rows]


@router.get("/sections")
def list_sections(ctx: LandingManager) -> SectionsOutput:
    """Seções da página, em ordem, e o formato de conteúdo de cada tipo."""
    return SectionsOutput(
        items=_sections_output(ctx, service.list_sections(ctx.scope)),
        defaults=SectionContents.model_validate({k: t() for k, t in CONTENT_TYPES.items()}),
    )


@router.put("/sections/order")
def reorder_sections(body: SectionOrderInput, ctx: LandingManager) -> list[SectionOutput]:
    """Ordena as seções da página."""
    return _sections_output(ctx, service.reorder_sections(ctx.scope, body.ids))


@router.patch("/sections/{section_id}")
def update_section(
    section_id: UUID, body: UpdateSectionInput, ctx: LandingManager
) -> SectionOutput:
    """Altera conteúdo, layout ou visibilidade. O conteúdo é conferido pelo tipo da seção."""
    return _sections_output(ctx, [service.update_section(ctx.scope, section_id, body)])[0]


@router.post("/preview")
def preview_page(body: PreviewInput, ctx: LandingManager) -> PreviewOutput:
    """A página como ela ficaria com o que está sendo editado. Não grava nada."""
    return page.preview(ctx.scope, body)


@router.post("/publish")
def publish_page(ctx: LandingManager) -> PublicationOutput:
    """Põe a página no ar. Daí em diante, o que a arena salva aparece na hora."""
    return PublicationOutput(published_at=service.set_published(ctx.scope, True).published_at)


@router.post("/unpublish")
def unpublish_page(ctx: LandingManager) -> PublicationOutput:
    """Tira a página do ar. O conteúdo continua salvo."""
    return PublicationOutput(published_at=service.set_published(ctx.scope, False).published_at)


@router.get("/seo")
def get_seo(ctx: LandingManager) -> SeoOutput:
    """Título, descrição e imagem usados em buscas e links."""
    return SeoOutput.model_validate(settings.get_seo(ctx.scope))


@router.put("/seo")
def update_seo(body: UpdateSeoInput, ctx: LandingManager) -> SeoOutput:
    """Altera os textos de busca. Divide a versão com os dados da arena."""
    values = body.model_dump(exclude={"version"})
    return SeoOutput.model_validate(settings.update_seo(ctx.scope, values, body.version))


@public_router.get(
    "/site", response_model=PublicSiteOutput, responses={304: {"description": "Nada mudou."}}
)
def get_site(
    response: Response,
    # Definido só pelo Nginx e pelo SSR (ADR-008). O Host comum é ignorado.
    x_tenant_host: Annotated[str | None, Header(include_in_schema=False)] = None,
    if_none_match: Annotated[str | None, Header(include_in_schema=False)] = None,
) -> Response | PublicSiteOutput:
    """O site da arena do endereço acessado: dados, aparência, seções visíveis e busca."""
    etag, found = site.load(x_tenant_host, if_none_match)
    # Pode ser guardado, desde que se pergunte a cada uso se ainda vale.
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if found is None:
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return PublicSiteOutput.model_validate(found)
