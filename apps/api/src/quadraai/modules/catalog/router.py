from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from quadraai.core import rate_limit, storage
from quadraai.modules.catalog import media, service
from quadraai.modules.catalog.models import (
    FacilityCatalog,
    MediaAsset,
    ModalityCatalog,
    TenantService,
)
from quadraai.modules.catalog.schemas import (
    CatalogItemOutput,
    CourtOutput,
    CreateCatalogItemInput,
    CreateCourtInput,
    CreateFacilityInput,
    CreateModalityInput,
    CreateServiceInput,
    FacilityOutput,
    MediaOutput,
    MediaPage,
    ModalityImpactOutput,
    ModalityOutput,
    OrderInput,
    PlatformCatalogItemOutput,
    ServiceOutput,
    StartUploadInput,
    UpdateCatalogItemInput,
    UpdateCourtInput,
    UpdateFacilityInput,
    UpdateMediaInput,
    UpdateModalityInput,
    UpdateServiceInput,
    UploadOutput,
    VariantOutput,
)
from quadraai.modules.identity.dependencies import CurrentPlatformAdmin, TenantContext, require

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["catálogo"])
platform_router = APIRouter(prefix="/api/platform/catalogs", tags=["console"])

CatalogManager = Annotated[TenantContext, Depends(require("catalog.manage"))]
CourtManager = Annotated[TenantContext, Depends(require("courts.manage"))]
MediaManager = Annotated[
    TenantContext, Depends(require("landing.manage", "courts.manage", "catalog.manage"))
]
# A agenda precisa destes dados, então quem a consulta também os lê.
ModalityReader = Annotated[TenantContext, Depends(require("catalog.manage", "schedule.read"))]
CourtReader = Annotated[TenantContext, Depends(require("courts.manage", "schedule.read"))]


# Mídia ------------------------------------------------------------------------------------


def _media_output(asset: MediaAsset) -> MediaOutput:
    return MediaOutput(
        id=asset.id,
        kind=asset.kind,
        status=asset.status,
        alt_text=asset.alt_text,
        width=asset.width,
        height=asset.height,
        rejection_reason=asset.rejection_reason,
        variants=[
            VariantOutput(url=storage.media_url(v["key"]), width=v["width"], height=v["height"])
            for v in asset.variants
        ],
        created_at=asset.created_at,
    )


@router.get("/media")
def list_media(
    ctx: MediaManager,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> MediaPage:
    """Imagens da arena, das mais novas às mais antigas."""
    items = media.list_media(ctx.scope, before=cursor, limit=limit)
    return MediaPage(
        items=[_media_output(item) for item in items],
        next_cursor=items[-1].id if len(items) == limit else None,
    )


@router.post("/media/uploads", status_code=201)
def start_upload(body: StartUploadInput, ctx: MediaManager) -> UploadOutput:
    """Registra a imagem e devolve o endereço assinado para um único PUT."""
    rate_limit.hit("upload-tenant", str(ctx.tenant_id), limit=200, window_seconds=3600)
    asset, url = media.start_upload(
        ctx.scope,
        kind=body.kind,
        mime_type=body.mime_type,
        size_bytes=body.size_bytes,
        alt_text=body.alt_text,
    )
    return UploadOutput(
        media=_media_output(asset),
        upload_url=url,
        headers={"Content-Type": body.mime_type},
        expires_in=storage.UPLOAD_SECONDS,
    )


@router.get("/media/{media_id}")
def get_media(media_id: UUID, ctx: MediaManager) -> MediaOutput:
    """Situação e versões de uma imagem."""
    return _media_output(media.get_media(ctx.scope, media_id))


@router.post("/media/{media_id}/complete")
def complete_upload(media_id: UUID, ctx: MediaManager) -> MediaOutput:
    """Avisa que o envio terminou. A imagem é validada e convertida em seguida."""
    return _media_output(media.complete_upload(ctx.scope, media_id))


@router.patch("/media/{media_id}")
def update_media(media_id: UUID, body: UpdateMediaInput, ctx: MediaManager) -> MediaOutput:
    """Altera o texto alternativo."""
    return _media_output(media.update_alt_text(ctx.scope, media_id, body.alt_text))


@router.delete("/media/{media_id}", status_code=204)
def delete_media(media_id: UUID, ctx: MediaManager) -> None:
    """Apaga uma imagem que não está em uso."""
    media.delete_media(ctx.scope, media_id)


# Modalidades ------------------------------------------------------------------------------


@router.get("/modalities/catalog")
def list_modality_catalog(ctx: CatalogManager) -> list[CatalogItemOutput]:
    """Modalidades do catálogo global que podem ser copiadas."""
    items = service.catalog_items(ctx.db, ModalityCatalog)
    return [CatalogItemOutput.model_validate(item) for item in items]


@router.get("/modalities")
def list_modalities(ctx: ModalityReader) -> list[ModalityOutput]:
    """Modalidades da arena, em ordem."""
    return [ModalityOutput.model_validate(m) for m in service.list_modalities(ctx.scope)]


@router.post("/modalities", status_code=201)
def create_modality(body: CreateModalityInput, ctx: CatalogManager) -> ModalityOutput:
    """Acrescenta uma modalidade, do catálogo ou própria."""
    return ModalityOutput.model_validate(service.create_modality(ctx.scope, body))


@router.put("/modalities/order")
def reorder_modalities(body: OrderInput, ctx: CatalogManager) -> list[ModalityOutput]:
    """Ordena as modalidades."""
    rows = service.reorder_modalities(ctx.scope, body.ids)
    return [ModalityOutput.model_validate(row) for row in rows]


@router.patch("/modalities/{modality_id}")
def update_modality(
    modality_id: UUID, body: UpdateModalityInput, ctx: CatalogManager
) -> ModalityOutput:
    """Altera só os campos enviados."""
    return ModalityOutput.model_validate(service.update_modality(ctx.scope, modality_id, body))


@router.get("/modalities/{modality_id}/impact")
def get_modality_impact(modality_id: UUID, ctx: CatalogManager) -> ModalityImpactOutput:
    """O que deixa de aparecer se a modalidade for desativada."""
    return ModalityImpactOutput(**service.modality_impact(ctx.scope, modality_id))


# Estrutura --------------------------------------------------------------------------------


@router.get("/facilities/catalog")
def list_facility_catalog(ctx: CatalogManager) -> list[CatalogItemOutput]:
    """Itens do catálogo global que podem ser copiados."""
    items = service.catalog_items(ctx.db, FacilityCatalog)
    return [CatalogItemOutput.model_validate(item) for item in items]


@router.get("/facilities")
def list_facilities(ctx: CatalogManager) -> list[FacilityOutput]:
    """Estrutura da arena, em ordem."""
    return [FacilityOutput.model_validate(row) for row in service.list_facilities(ctx.scope)]


@router.post("/facilities", status_code=201)
def create_facility(body: CreateFacilityInput, ctx: CatalogManager) -> FacilityOutput:
    """Acrescenta um item, do catálogo ou próprio."""
    return FacilityOutput.model_validate(service.create_facility(ctx.scope, body))


@router.put("/facilities/order")
def reorder_facilities(body: OrderInput, ctx: CatalogManager) -> list[FacilityOutput]:
    """Ordena a estrutura."""
    rows = service.reorder_facilities(ctx.scope, body.ids)
    return [FacilityOutput.model_validate(row) for row in rows]


@router.patch("/facilities/{facility_id}")
def update_facility(
    facility_id: UUID, body: UpdateFacilityInput, ctx: CatalogManager
) -> FacilityOutput:
    """Altera só os campos enviados."""
    return FacilityOutput.model_validate(service.update_facility(ctx.scope, facility_id, body))


@router.delete("/facilities/{facility_id}", status_code=204)
def delete_facility(facility_id: UUID, ctx: CatalogManager) -> None:
    """Apaga um item da estrutura."""
    service.delete_facility(ctx.scope, facility_id)


# Serviços ---------------------------------------------------------------------------------


def _service_output(view: tuple[TenantService, list[UUID]]) -> ServiceOutput:
    row, media_ids = view
    return ServiceOutput(
        media_ids=media_ids,
        **{name: getattr(row, name) for name in ServiceOutput.model_fields if name != "media_ids"},
    )


@router.get("/services")
def list_services(ctx: CatalogManager) -> list[ServiceOutput]:
    """Serviços em ordem, sem os arquivados."""
    return [_service_output(view) for view in service.list_services(ctx.scope)]


@router.post("/services", status_code=201)
def create_service(body: CreateServiceInput, ctx: CatalogManager) -> ServiceOutput:
    """Cria um serviço."""
    return _service_output(service.create_service(ctx.scope, body))


@router.put("/services/order")
def reorder_services(body: OrderInput, ctx: CatalogManager) -> list[ServiceOutput]:
    """Ordena os serviços."""
    return [_service_output(view) for view in service.reorder_services(ctx.scope, body.ids)]


@router.patch("/services/{service_id}")
def update_service(
    service_id: UUID, body: UpdateServiceInput, ctx: CatalogManager
) -> ServiceOutput:
    """Altera só os campos enviados."""
    return _service_output(service.update_service(ctx.scope, service_id, body))


@router.post("/services/{service_id}/archive", status_code=204)
def archive_service(service_id: UUID, ctx: CatalogManager) -> None:
    """Arquiva um serviço e libera as imagens."""
    service.archive_service(ctx.scope, service_id)


# Quadras ----------------------------------------------------------------------------------


def _court_output(view: service.CourtView) -> CourtOutput:
    row, modality_ids, media_ids = view
    own = CourtOutput.model_fields.keys() - {"modality_ids", "media_ids"}
    return CourtOutput(
        modality_ids=modality_ids,
        media_ids=media_ids,
        **{name: getattr(row, name) for name in own},
    )


@router.get("/courts")
def list_courts(ctx: CourtReader) -> list[CourtOutput]:
    """Quadras em ordem, sem as arquivadas."""
    return [_court_output(view) for view in service.list_courts(ctx.scope)]


@router.post("/courts", status_code=201)
def create_court(body: CreateCourtInput, ctx: CourtManager) -> CourtOutput:
    """Cria uma quadra. Só as ativas contam no limite do plano."""
    return _court_output(service.create_court(ctx.scope, body))


@router.put("/courts/order")
def reorder_courts(body: OrderInput, ctx: CourtManager) -> list[CourtOutput]:
    """Ordena as quadras."""
    return [_court_output(view) for view in service.reorder_courts(ctx.scope, body.ids)]


@router.get("/courts/{court_id}")
def get_court(court_id: UUID, ctx: CourtReader) -> CourtOutput:
    """Dados de uma quadra."""
    return _court_output(service.get_court(ctx.scope, court_id))


@router.patch("/courts/{court_id}")
def update_court(court_id: UUID, body: UpdateCourtInput, ctx: CourtManager) -> CourtOutput:
    """Altera só os campos enviados. As listas são trocadas por inteiro."""
    return _court_output(service.update_court(ctx.scope, court_id, body))


@router.post("/courts/{court_id}/archive", status_code=204)
def archive_court(court_id: UUID, ctx: CourtManager) -> None:
    """Arquiva a quadra e libera o nome e a vaga no plano."""
    service.archive_court(ctx.scope, court_id)


# Console: catálogos globais ----------------------------------------------------------------


@platform_router.get("/modalities")
def list_platform_modalities(_: CurrentPlatformAdmin) -> list[PlatformCatalogItemOutput]:
    """Catálogo global de modalidades, com os itens desativados."""
    items = service.platform_catalog(ModalityCatalog)
    return [PlatformCatalogItemOutput.model_validate(item) for item in items]


@platform_router.post("/modalities", status_code=201)
def create_platform_modality(
    body: CreateCatalogItemInput, admin: CurrentPlatformAdmin
) -> PlatformCatalogItemOutput:
    """Acrescenta uma modalidade ao catálogo global."""
    row = service.create_catalog_item(ModalityCatalog, body, admin.user_id)
    return PlatformCatalogItemOutput.model_validate(row)


@platform_router.patch("/modalities/{item_id}")
def update_platform_modality(
    item_id: UUID, body: UpdateCatalogItemInput, admin: CurrentPlatformAdmin
) -> PlatformCatalogItemOutput:
    """Altera uma modalidade do catálogo. As arenas que já a copiaram não mudam."""
    row = service.update_catalog_item(ModalityCatalog, item_id, body, admin.user_id)
    return PlatformCatalogItemOutput.model_validate(row)


@platform_router.get("/facilities")
def list_platform_facilities(_: CurrentPlatformAdmin) -> list[PlatformCatalogItemOutput]:
    """Catálogo global de estrutura, com os itens desativados."""
    items = service.platform_catalog(FacilityCatalog)
    return [PlatformCatalogItemOutput.model_validate(item) for item in items]


@platform_router.post("/facilities", status_code=201)
def create_platform_facility(
    body: CreateCatalogItemInput, admin: CurrentPlatformAdmin
) -> PlatformCatalogItemOutput:
    """Acrescenta um item ao catálogo global de estrutura."""
    row = service.create_catalog_item(FacilityCatalog, body, admin.user_id)
    return PlatformCatalogItemOutput.model_validate(row)


@platform_router.patch("/facilities/{item_id}")
def update_platform_facility(
    item_id: UUID, body: UpdateCatalogItemInput, admin: CurrentPlatformAdmin
) -> PlatformCatalogItemOutput:
    """Altera um item do catálogo global. As arenas que já o copiaram não mudam."""
    row = service.update_catalog_item(FacilityCatalog, item_id, body, admin.user_id)
    return PlatformCatalogItemOutput.model_validate(row)
