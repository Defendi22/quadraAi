"""Console da plataforma. Usa app_platform, que não acessa clientes, reservas nem pagamentos."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID, uuid7

from sqlalchemy import Row, Select, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core.db import transaction
from quadraai.core.errors import ApiError, not_found
from quadraai.modules.audit import service as audit
from quadraai.modules.audit.models import AuditLog
from quadraai.modules.domains import service as domains
from quadraai.modules.domains.models import TenantDomain
from quadraai.modules.identity import service as identity
from quadraai.modules.identity.auth_service import confirm_password
from quadraai.modules.identity.models import Role, TenantUser, UserToken
from quadraai.modules.platform.models import (
    Module,
    Plan,
    PlanModule,
    Subscription,
    Tenant,
    TenantModule,
)
from quadraai.modules.platform.schemas import CreateTenantInput


def list_plans() -> list[Plan]:
    with transaction("platform") as db:
        return list(db.scalars(select(Plan).where(Plan.is_active).order_by(Plan.position)))


def _tenants_query() -> Select[Tenant, str | None, str | None]:
    return (
        select(Tenant, Plan.name, Subscription.status)
        .outerjoin(
            Subscription,
            (Subscription.tenant_id == Tenant.id) & (Subscription.status != "cancelled"),
        )
        .outerjoin(Plan, Plan.id == Subscription.plan_id)
    )


def _without_owner(db: Session) -> set[UUID]:
    return set(db.scalars(text("SELECT platform_tenants_without_owner()")))


def list_tenants(
    *, search: str | None, status: str | None, cursor: UUID | None, limit: int
) -> tuple[list[Row[Tenant, str | None, str | None]], set[UUID]]:
    """Devolve a página e os IDs das arenas que ainda não têm proprietário."""
    query = _tenants_query()
    if search:
        query = query.where(
            or_(
                Tenant.name.icontains(search, autoescape=True),
                Tenant.slug.icontains(search, autoescape=True),
            )
        )
    if status:
        query = query.where(Tenant.status == status)
    if cursor:
        query = query.where(Tenant.id < cursor)
    with transaction("platform") as db:
        page = list(db.execute(query.order_by(Tenant.id.desc()).limit(limit)))
        return page, _without_owner(db)


def count_tenants() -> dict[str, int]:
    with transaction("platform") as db:
        rows = db.execute(select(Tenant.status, func.count()).group_by(Tenant.status))
        counts = {"active": 0, "suspended": 0, "cancelled": 0} | {s: n for s, n in rows}
        return counts | {"without_owner": len(_without_owner(db))}


def create_tenant(data: CreateTenantInput, actor_id: UUID) -> UUID:
    """Cria tudo em uma transação: tenant, assinatura, domínio, funções, módulos e convite."""
    tenant_id = uuid7()
    try:
        with transaction("platform", tenant_id=tenant_id) as db:
            plan = db.get(Plan, data.plan_id)
            if plan is None or not plan.is_active:
                raise ApiError(
                    422, "validation_error", "Confira os campos destacados.",
                    fields={"plan_id": "Escolha um plano da lista."},
                )  # fmt: skip
            tenant = Tenant(id=tenant_id, slug=data.slug, name=data.name, timezone=data.timezone)
            db.add(tenant)
            db.flush()
            db.add(
                Subscription(
                    tenant_id=tenant_id,
                    plan_id=plan.id,
                    status="active",
                    contracted_price_cents=plan.price_cents,
                )
            )
            domains.create_platform_domain(db, tenant_id, data.slug)
            roles = identity.seed_roles(db, tenant_id)
            core_modules = db.scalars(
                select(Module.key)
                .join(PlanModule, PlanModule.module_key == Module.key)
                .where(PlanModule.plan_id == plan.id, Module.is_core)
            )
            db.add_all(
                TenantModule(tenant_id=tenant_id, module_key=key, enabled=True)
                for key in core_modules
            )
            db.flush()
            identity.create_invitation(db, tenant, data.owner_email, roles["owner"])
            audit.record(
                db, "tenant.created", "tenant", actor_kind="platform", tenant_id=tenant_id,
                actor_user_id=actor_id, entity_id=tenant_id,
                changes={"name": data.name, "slug": data.slug, "plan": plan.code},
            )  # fmt: skip
    except IntegrityError as error:
        constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", "") or ""
        if constraint in ("tenants_slug_key", "tenant_domains_active_hostname"):
            raise ApiError(
                409, "slug_taken", "Esse endereço já está em uso.",
                fields={"slug": "Esse endereço já está em uso."},
            ) from error  # fmt: skip
        raise
    return tenant_id


@dataclass(frozen=True)
class TenantDetails:
    tenant: Tenant
    plan_name: str | None
    subscription_status: str | None
    domains: list[TenantDomain]
    owners_active: int
    owner_invitation: tuple[str, datetime] | None
    history: list[AuditLog]


def get_tenant(tenant_id: UUID) -> TenantDetails:
    with transaction("platform", tenant_id=tenant_id) as db:
        row = db.execute(_tenants_query().where(Tenant.id == tenant_id)).one_or_none()
        if row is None:
            raise not_found()
        owner_role = select(Role.id).where(Role.tenant_id == tenant_id, Role.key == "owner")
        invitation = db.execute(
            select(UserToken.email, UserToken.expires_at).where(
                UserToken.tenant_id == tenant_id,
                UserToken.role_id == owner_role.scalar_subquery(),
                UserToken.used_at.is_(None),
            )
        ).first()
        history = db.scalars(
            select(AuditLog)
            .where(
                AuditLog.tenant_id == tenant_id,
                AuditLog.entity_type == "tenant",
            )
            .order_by(AuditLog.id.desc())
            .limit(20)
        )
        return TenantDetails(
            tenant=row[0],
            plan_name=row[1],
            subscription_status=row[2],
            domains=domains.list_domains(db, tenant_id),
            owners_active=db.scalar(
                select(func.count())
                .select_from(TenantUser)
                .where(
                    TenantUser.tenant_id == tenant_id,
                    TenantUser.status == "active",
                    TenantUser.role_id == owner_role.scalar_subquery(),
                )
            )
            or 0,
            owner_invitation=(invitation[0], invitation[1]) if invitation else None,
            history=list(history),
        )


def _lock_tenant(db: Session, tenant_id: UUID) -> Tenant:
    tenant = db.scalar(select(Tenant).where(Tenant.id == tenant_id).with_for_update())
    if tenant is None:
        raise not_found()
    return tenant


def _change_status(
    tenant_id: UUID, actor_id: UUID, *, expected: str, target: str, action: str, reason: str
) -> None:
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = _lock_tenant(db, tenant_id)
        if tenant.status != expected:
            raise ApiError(
                409, "invalid_transition", "A situação desta arena mudou. Atualize a página."
            )
        tenant.status = target
        audit.record(
            db, action, "tenant", actor_kind="platform", tenant_id=tenant_id,
            actor_user_id=actor_id, entity_id=tenant_id,
            changes={"status": [expected, target], "reason": reason},
        )  # fmt: skip


def suspend_tenant(tenant_id: UUID, actor_id: UUID, reason: str, password: str) -> None:
    confirm_password(actor_id, password)
    _change_status(
        tenant_id, actor_id,
        expected="active", target="suspended", action="tenant.suspended", reason=reason,
    )  # fmt: skip


def reactivate_tenant(tenant_id: UUID, actor_id: UUID, reason: str) -> None:
    _change_status(
        tenant_id, actor_id,
        expected="suspended", target="active", action="tenant.reactivated", reason=reason,
    )  # fmt: skip


def invite_owner(tenant_id: UUID, actor_id: UUID, email: str) -> None:
    """Reenvia ou troca o convite do proprietário."""
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = _lock_tenant(db, tenant_id)
        role_id = db.scalars(
            select(Role.id).where(Role.tenant_id == tenant_id, Role.key == "owner")
        ).one()
        identity.create_invitation(db, tenant, email, role_id)
        audit.record(
            db, "tenant.owner_invited", "tenant", actor_kind="platform", tenant_id=tenant_id,
            actor_user_id=actor_id, entity_id=tenant_id,
        )  # fmt: skip
