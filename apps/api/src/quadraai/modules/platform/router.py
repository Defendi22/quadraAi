from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from quadraai.core import rate_limit
from quadraai.core.config import get_settings
from quadraai.modules.identity.dependencies import CurrentPlatformAdmin
from quadraai.modules.platform import service
from quadraai.modules.platform.schemas import (
    ChangePlanInput,
    CreateTenantInput,
    DomainOutput,
    FeatureInput,
    FeatureOutput,
    HistoryItem,
    OwnerInvitationInput,
    OwnerInvitationOutput,
    PlanOutput,
    ReasonInput,
    SuspendInput,
    TenantCounts,
    TenantDetail,
    TenantListItem,
    TenantPage,
    TenantStatus,
)

router = APIRouter(prefix="/api/platform", tags=["console"])


@router.get("/plans")
def list_plans(_: CurrentPlatformAdmin) -> list[PlanOutput]:
    """Planos disponíveis para contratação."""
    return [PlanOutput.model_validate(plan) for plan in service.list_plans()]


@router.get("/tenants")
def list_tenants(
    _: CurrentPlatformAdmin,
    search: Annotated[str | None, Query(max_length=80)] = None,
    status: TenantStatus | None = None,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> TenantPage:
    """Arenas, com busca e filtro por situação."""
    rows, without_owner = service.list_tenants(
        search=search, status=status, cursor=cursor, limit=limit
    )
    items = [
        TenantListItem(
            id=tenant.id,
            slug=tenant.slug,
            name=tenant.name,
            status=tenant.status,
            plan_name=plan_name,
            subscription_status=subscription_status,
            has_owner=tenant.id not in without_owner,
            created_at=tenant.created_at,
        )
        for tenant, plan_name, subscription_status in rows
    ]
    return TenantPage(items=items, next_cursor=items[-1].id if len(items) == limit else None)


@router.get("/tenants/counts")
def count_tenants(_: CurrentPlatformAdmin) -> TenantCounts:
    """Quantidade de arenas por situação."""
    return TenantCounts(**service.count_tenants())


@router.post("/tenants", status_code=201)
def create_tenant(body: CreateTenantInput, admin: CurrentPlatformAdmin) -> TenantDetail:
    """Cria a arena com configuração inicial e convida o proprietário."""
    return _detail(service.create_tenant(body, admin.user_id))


@router.get("/tenants/{tenant_id}")
def get_tenant(tenant_id: UUID, _: CurrentPlatformAdmin) -> TenantDetail:
    """Dados de uma arena para o console."""
    return _detail(tenant_id)


@router.post("/tenants/{tenant_id}/suspend")
def suspend_tenant(
    tenant_id: UUID, body: SuspendInput, admin: CurrentPlatformAdmin
) -> TenantDetail:
    """Suspende a arena. Exige a senha de quem está no console."""
    rate_limit.hit("confirm-password", str(admin.user_id), limit=5, window_seconds=300)
    service.suspend_tenant(tenant_id, admin.user_id, body.reason, body.password)
    return _detail(tenant_id)


@router.post("/tenants/{tenant_id}/reactivate")
def reactivate_tenant(
    tenant_id: UUID, body: ReasonInput, admin: CurrentPlatformAdmin
) -> TenantDetail:
    """Reativa uma arena suspensa."""
    service.reactivate_tenant(tenant_id, admin.user_id, body.reason)
    return _detail(tenant_id)


@router.post("/tenants/{tenant_id}/owner-invitation")
def invite_owner(
    tenant_id: UUID, body: OwnerInvitationInput, admin: CurrentPlatformAdmin
) -> TenantDetail:
    """Convida um proprietário para a arena."""
    service.invite_owner(tenant_id, admin.user_id, body.email)
    return _detail(tenant_id)


@router.put("/tenants/{tenant_id}/subscription")
def change_plan(
    tenant_id: UUID, body: ChangePlanInput, admin: CurrentPlatformAdmin
) -> TenantDetail:
    """Troca o plano na hora. Nada é apagado."""
    service.change_plan(tenant_id, admin.user_id, body.plan_id)
    return _detail(tenant_id)


@router.get("/tenants/{tenant_id}/features")
def list_features(tenant_id: UUID, _: CurrentPlatformAdmin) -> list[FeatureOutput]:
    """Exceções ao plano dadas a uma arena."""
    return [FeatureOutput.model_validate(item) for item in service.list_features(tenant_id)]


@router.post("/tenants/{tenant_id}/features")
def set_feature(tenant_id: UUID, body: FeatureInput, admin: CurrentPlatformAdmin) -> FeatureOutput:
    """Cria ou troca a exceção de um módulo ou de um limite."""
    return FeatureOutput.model_validate(service.set_feature(tenant_id, admin.user_id, body))


@router.delete("/tenants/{tenant_id}/features/{feature_id}", status_code=204)
def remove_feature(tenant_id: UUID, feature_id: UUID, admin: CurrentPlatformAdmin) -> None:
    """Remove a exceção. Volta a valer o plano."""
    service.remove_feature(tenant_id, admin.user_id, feature_id)


def _detail(tenant_id: UUID) -> TenantDetail:
    data = service.get_tenant(tenant_id)
    tenant = data.tenant
    settings = get_settings()
    return TenantDetail(
        id=tenant.id,
        slug=tenant.slug,
        name=tenant.name,
        status=tenant.status,
        plan_name=data.plan_name,
        subscription_status=data.subscription_status,
        has_owner=data.owners_active > 0,
        created_at=tenant.created_at,
        timezone=tenant.timezone,
        published_at=tenant.published_at,
        owners_active=data.owners_active,
        owner_invitation=(
            OwnerInvitationOutput(
                email=data.owner_invitation[0], expires_at=data.owner_invitation[1]
            )
            if data.owner_invitation
            else None
        ),
        domains=[
            DomainOutput(
                hostname=domain.hostname,
                url=settings.tenant_url(domain.hostname),
                kind=domain.kind,
                status=domain.status,
                is_primary=domain.is_primary,
            )
            for domain in data.domains
        ],
        history=[
            HistoryItem(
                id=item.id,
                action=item.action,
                reason=item.changes.get("reason"),
                created_at=item.created_at,
            )
            for item in data.history
        ],
    )
