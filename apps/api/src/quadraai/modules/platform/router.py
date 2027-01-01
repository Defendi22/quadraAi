from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from quadraai.core import rate_limit
from quadraai.core.config import get_settings
from quadraai.modules.domains.models import TenantDomain
from quadraai.modules.identity.dependencies import CurrentPlatformAdmin
from quadraai.modules.platform import plans, service, subscriptions
from quadraai.modules.platform.schemas import (
    CreateTenantInput,
    DomainItem,
    DomainOutput,
    DomainPage,
    DomainStatus,
    EntitlementsOutput,
    FeatureInput,
    FeatureOutput,
    HistoryItem,
    LimitRightOutput,
    MetricsOutput,
    ModuleRightOutput,
    OwnerInvitationInput,
    OwnerInvitationOutput,
    PlanInput,
    PlanLimitsOutput,
    PlanModuleOutput,
    PlanOutput,
    ReasonInput,
    ReservationTotals,
    SubscriptionDetail,
    SubscriptionInput,
    SubscriptionItem,
    SubscriptionPage,
    SuspendInput,
    TenantCounts,
    TenantDetail,
    TenantListItem,
    TenantPage,
    TenantStatus,
    UpdatePlanInput,
)

router = APIRouter(prefix="/api/platform", tags=["console"])


@router.get("/metrics")
def get_metrics(_: CurrentPlatformAdmin) -> MetricsOutput:
    """Receita mensal contratada e contratos por situação."""
    return MetricsOutput.model_validate(subscriptions.metrics())


@router.get("/metrics/reservations")
def get_reservation_totals(
    _: CurrentPlatformAdmin, days: Annotated[int, Query(ge=1, le=365)] = 30
) -> ReservationTotals:
    """Jogos dos últimos dias, somando todas as arenas."""
    return ReservationTotals.model_validate(service.reservation_totals(days))


@router.get("/modules")
def list_all_modules(_: CurrentPlatformAdmin) -> list[PlanModuleOutput]:
    """Módulos que um plano pode ter."""
    return [
        PlanModuleOutput(
            key=row.key,
            name=row.name,
            description=row.description,
            depends_on=row.depends_on,
            released=released,
        )
        for row, released in plans.list_modules()
    ]


@router.get("/plans")
def list_plans(_: CurrentPlatformAdmin) -> list[PlanOutput]:
    """Todos os planos, à venda ou não, com módulos e limites."""
    return [_plan(view) for view in plans.list_plans()]


@router.post("/plans", status_code=201)
def create_plan(body: PlanInput, admin: CurrentPlatformAdmin) -> PlanOutput:
    """Cria um plano."""
    return _plan(plans.create_plan(admin.user_id, body))


@router.put("/plans/{plan_id}")
def update_plan(plan_id: UUID, body: UpdatePlanInput, admin: CurrentPlatformAdmin) -> PlanOutput:
    """Altera o plano. Módulos e limites valem na hora para as arenas que o têm."""
    return _plan(plans.update_plan(admin.user_id, plan_id, body))


@router.get("/subscriptions")
def list_subscriptions(
    _: CurrentPlatformAdmin,
    situation: Literal["current", "overdue", "trialing"] | None = None,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> SubscriptionPage:
    """Contratos das arenas, a começar pelo que vence antes."""
    rows = subscriptions.list_subscriptions(situation=situation, offset=offset, limit=limit)
    return SubscriptionPage(
        items=[SubscriptionItem.model_validate(row) for row in rows],
        next_offset=offset + limit if len(rows) == limit else None,
    )


@router.get("/domains")
def list_domains(
    _: CurrentPlatformAdmin,
    search: Annotated[str | None, Query(max_length=80)] = None,
    kind: Literal["platform", "custom"] | None = None,
    status: DomainStatus | None = None,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> DomainPage:
    """Endereços de todas as arenas, com busca e filtros."""
    rows = service.list_domains(search=search, kind=kind, status=status, cursor=cursor, limit=limit)
    items = [
        DomainItem(
            **_domain(domain).model_dump(),
            tenant_id=tenant.id,
            tenant_name=tenant.name,
            created_at=domain.created_at,
        )
        for domain, tenant in rows
    ]
    return DomainPage(items=items, next_cursor=items[-1].id if len(items) == limit else None)


@router.post("/domains/{domain_id}/disable")
def disable_domain(domain_id: UUID, body: ReasonInput, admin: CurrentPlatformAdmin) -> TenantDetail:
    """Tira um endereço do ar."""
    return _detail(
        service.change_domain(domain_id, admin.user_id, active=False, reason=body.reason)
    )


@router.post("/domains/{domain_id}/activate")
def activate_domain(
    domain_id: UUID, body: ReasonInput, admin: CurrentPlatformAdmin
) -> TenantDetail:
    """Devolve um endereço desativado."""
    return _detail(service.change_domain(domain_id, admin.user_id, active=True, reason=body.reason))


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
    """Convida um proprietário para a arena. Exige a senha de quem está no console."""
    rate_limit.hit("confirm-password", str(admin.user_id), limit=5, window_seconds=300)
    service.invite_owner(tenant_id, admin.user_id, body.email, body.password)
    return _detail(tenant_id)


@router.put("/tenants/{tenant_id}/subscription")
def update_subscription(
    tenant_id: UUID, body: SubscriptionInput, admin: CurrentPlatformAdmin
) -> TenantDetail:
    """Altera o contrato: plano, situação, preço, datas e observação. Nada é apagado."""
    subscriptions.update_subscription(tenant_id, admin.user_id, body)
    return _detail(tenant_id)


@router.get("/tenants/{tenant_id}/entitlements")
def get_entitlements(tenant_id: UUID, _: CurrentPlatformAdmin) -> EntitlementsOutput:
    """Módulos e limites que valem para uma arena, com o plano e as exceções."""
    modules, limits = service.get_entitlements(tenant_id)
    return EntitlementsOutput(
        modules=[ModuleRightOutput.model_validate(item) for item in modules],
        limits=[LimitRightOutput.model_validate(item) for item in limits],
    )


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


def _plan(view: plans.PlanView) -> PlanOutput:
    plan = view.plan
    return PlanOutput(
        id=plan.id,
        code=plan.code,
        name=plan.name,
        description=plan.description,
        price_cents=plan.price_cents,
        is_active=plan.is_active,
        modules=view.modules,
        # Sem linha no plano, o limite é zero, como em settings.entitlements.
        limits=PlanLimitsOutput(
            active_courts=view.limits.get("active_courts", 0),
            staff_users=view.limits.get("staff_users", 0),
        ),
        arenas=view.arenas,
        version=plan.version,
    )


def _domain(domain: TenantDomain) -> DomainOutput:
    return DomainOutput(
        id=domain.id,
        hostname=domain.hostname,
        url=get_settings().tenant_url(domain.hostname),
        kind=domain.kind,
        status=domain.status,
        is_primary=domain.is_primary,
    )


def _detail(tenant_id: UUID) -> TenantDetail:
    data = service.get_tenant(tenant_id)
    tenant = data.tenant
    contract = data.contract
    return TenantDetail(
        id=tenant.id,
        slug=tenant.slug,
        name=tenant.name,
        status=tenant.status,
        plan_name=data.plan_name,
        subscription_status=contract.subscription.status if contract else None,
        subscription=(
            SubscriptionDetail.model_validate(
                {
                    key: getattr(contract.subscription, key)
                    for key in SubscriptionDetail.model_fields
                    if key != "situation"
                }
                | {"situation": contract.situation}
            )
            if contract
            else None
        ),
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
        domains=[_domain(domain) for domain in data.domains],
        history=[
            HistoryItem(
                id=item.id,
                action=item.action,
                reason=item.changes.get("reason"),
                changes={key: value for key, value in item.changes.items() if key != "reason"},
                created_at=item.created_at,
            )
            for item in data.history
        ],
    )
