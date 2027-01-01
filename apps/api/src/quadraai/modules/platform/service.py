"""Console da plataforma. Usa app_platform, que não acessa clientes, reservas nem pagamentos."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID, uuid7

from sqlalchemy import Row, Select, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core import outbox
from quadraai.core.db import transaction
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.modules.audit import service as audit
from quadraai.modules.audit.models import AuditLog
from quadraai.modules.domains import service as domains
from quadraai.modules.domains.models import TenantDomain
from quadraai.modules.identity import service as identity
from quadraai.modules.identity.auth_service import confirm_password
from quadraai.modules.identity.models import Role, TenantUser, User, UserToken
from quadraai.modules.platform.locking import lock_tenant
from quadraai.modules.platform.models import (
    Module,
    Plan,
    PlanLimit,
    PlanModule,
    Subscription,
    Tenant,
    TenantFeature,
    TenantModule,
)
from quadraai.modules.platform.schemas import CreateTenantInput, FeatureInput
from quadraai.modules.platform.subscriptions import Contract, current_contract
from quadraai.modules.settings import entitlements
from quadraai.modules.settings.defaults import seed_configuration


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


def reservation_totals(days: int) -> Row[Any]:
    """O console não enxerga reservas. Só estas somas saem do banco."""
    with transaction("platform") as db:
        return db.execute(
            text("SELECT * FROM platform_reservation_totals(:days)"), {"days": days}
        ).one()


def _active_plan(db: Session, plan_id: UUID) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None or not plan.is_active:
        raise invalid(plan_id="Escolha um plano da lista.")
    return plan


def create_tenant(data: CreateTenantInput, actor_id: UUID) -> UUID:
    """Cria em uma transação o tenant, a assinatura, o domínio, a configuração e o convite."""
    tenant_id = uuid7()
    try:
        with transaction("platform", tenant_id=tenant_id) as db:
            plan = _active_plan(db, data.plan_id)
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
            seed_configuration(db, tenant_id)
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
    contract: Contract | None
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
            contract=current_contract(db, tenant_id),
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


def _change_status(
    tenant_id: UUID, actor_id: UUID, *, expected: str, target: str, action: str, reason: str
) -> None:
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = lock_tenant(db, tenant_id)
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


def invite_owner(tenant_id: UUID, actor_id: UUID, email: str, password: str) -> None:
    """Reenvia ou troca o convite do proprietário.

    Quem aceita vê todos os dados da arena. Por isso exige a senha e avisa os donos atuais.
    """
    confirm_password(actor_id, password)
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = lock_tenant(db, tenant_id)
        role_id = db.scalars(
            select(Role.id).where(Role.tenant_id == tenant_id, Role.key == "owner")
        ).one()
        identity.create_invitation(db, tenant, email, role_id)
        owners = db.scalars(
            select(User.email)
            .join(TenantUser, TenantUser.user_id == User.id)
            .where(
                TenantUser.tenant_id == tenant_id,
                TenantUser.role_id == role_id,
                TenantUser.status == "active",
            )
        )
        for owner in owners:
            outbox.publish(
                db, "email.owner_invited",
                {"to": owner, "tenant_name": tenant.name, "invited": email},
                tenant_id=tenant_id,
            )  # fmt: skip
        audit.record(
            db, "tenant.owner_invited", "tenant", actor_kind="platform", tenant_id=tenant_id,
            actor_user_id=actor_id, entity_id=tenant_id,
        )  # fmt: skip


# Plano e exceções -------------------------------------------------------------------------


@dataclass(frozen=True)
class ModuleRight:
    key: str
    name: str
    in_plan: bool
    # O que vale agora, com o plano e a exceção.
    available: bool
    enabled: bool
    released: bool
    exception: TenantFeature | None


@dataclass(frozen=True)
class LimitRight:
    key: str
    in_plan: int | None
    limit: int | None
    used: int
    exception: TenantFeature | None


def get_entitlements(tenant_id: UUID) -> tuple[list[ModuleRight], list[LimitRight]]:
    """O que a arena pode usar e de onde vem cada direito. A regra é a mesma do painel dela."""
    with transaction("platform", tenant_id=tenant_id) as db:
        if db.get(Tenant, tenant_id) is None:
            raise not_found()
        plan_id = entitlements.current_plan_id(db, tenant_id)
        in_plan = set(
            db.scalars(select(PlanModule.module_key).where(PlanModule.plan_id == plan_id))
        )
        in_limits: dict[str, int | None] = {
            row.limit_key: row.limit_value
            for row in db.scalars(select(PlanLimit).where(PlanLimit.plan_id == plan_id))
        }
        exceptions = {
            row.module_key or row.limit_key: row
            for row in db.scalars(select(TenantFeature).where(TenantFeature.tenant_id == tenant_id))
        }
        states = entitlements.module_states(db, tenant_id, with_pending=False)
        limits = [entitlements.limit_state(db, tenant_id, key) for key in entitlements.LIMIT_KEYS]
        return [
            ModuleRight(
                key=key,
                name=state.name,
                in_plan=key in in_plan,
                available=state.available,
                enabled=state.enabled,
                released=key in entitlements.RELEASED,
                exception=exceptions.get(key),
            )
            for key, state in states.items()
        ], [
            LimitRight(
                key=state.key,
                in_plan=in_limits.get(state.key, 0),
                limit=state.limit,
                used=state.used,
                exception=exceptions.get(state.key),
            )
            for state in limits
        ]


def list_features(tenant_id: UUID) -> list[TenantFeature]:
    with transaction("platform", tenant_id=tenant_id) as db:
        if db.get(Tenant, tenant_id) is None:
            raise not_found()
        return list(
            db.scalars(
                select(TenantFeature)
                .where(TenantFeature.tenant_id == tenant_id)
                .order_by(TenantFeature.id)
            )
        )


def set_feature(tenant_id: UUID, actor_id: UUID, data: FeatureInput) -> TenantFeature:
    """Cria a exceção ou troca a que já existe para o mesmo módulo ou limite."""
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = lock_tenant(db, tenant_id)
        if data.module_key and db.get(Module, data.module_key) is None:
            raise invalid(module_key="Escolha um módulo da lista.")
        row = db.scalar(
            select(TenantFeature).where(
                TenantFeature.tenant_id == tenant_id,
                TenantFeature.module_key == data.module_key
                if data.module_key
                else TenantFeature.limit_key == data.limit_key,
            )
        )
        values = data.model_dump() | {"created_by": actor_id}
        if row is None:
            row = TenantFeature(id=uuid7(), tenant_id=tenant_id, **values)
            db.add(row)
        else:
            for key, value in values.items():
                setattr(row, key, value)
        tenant.config_version += 1
        db.flush()
        db.refresh(row)
        audit.record(
            db, "tenant.feature_set", "tenant", actor_kind="platform", tenant_id=tenant_id,
            actor_user_id=actor_id, entity_id=tenant_id,
            changes=data.model_dump(mode="json", exclude_none=True),
        )  # fmt: skip
        return row


def remove_feature(tenant_id: UUID, actor_id: UUID, feature_id: UUID) -> None:
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = lock_tenant(db, tenant_id)
        row = db.scalar(
            select(TenantFeature).where(
                TenantFeature.tenant_id == tenant_id, TenantFeature.id == feature_id
            )
        )
        if row is None:
            raise not_found()
        db.delete(row)
        tenant.config_version += 1
        audit.record(
            db, "tenant.feature_removed", "tenant", actor_kind="platform", tenant_id=tenant_id,
            actor_user_id=actor_id, entity_id=tenant_id,
            changes={"removed": row.module_key or row.limit_key},
        )  # fmt: skip


# Domínios ---------------------------------------------------------------------------------


def list_domains(
    *,
    search: str | None,
    kind: str | None,
    status: str | None,
    cursor: UUID | None,
    limit: int,
) -> list[Row[TenantDomain, Tenant]]:
    query = select(TenantDomain, Tenant).join(Tenant, Tenant.id == TenantDomain.tenant_id)
    if search:
        query = query.where(
            or_(
                TenantDomain.hostname.icontains(search, autoescape=True),
                Tenant.name.icontains(search, autoescape=True),
            )
        )
    if kind:
        query = query.where(TenantDomain.kind == kind)
    if status:
        query = query.where(TenantDomain.status == status)
    if cursor:
        query = query.where(TenantDomain.id < cursor)
    with transaction("platform") as db:
        return list(db.execute(query.order_by(TenantDomain.id.desc()).limit(limit)))


def change_domain(domain_id: UUID, actor_id: UUID, *, active: bool, reason: str) -> UUID:
    """Tira um endereço do ar ou o devolve. Devolve o ID da arena."""
    with transaction("platform") as db:
        tenant_id = db.scalar(select(TenantDomain.tenant_id).where(TenantDomain.id == domain_id))
        if tenant_id is None:
            raise not_found()
        tenant = lock_tenant(db, tenant_id)
        hostname = (domains.activate if active else domains.disable)(db, tenant_id, domain_id)
        tenant.config_version += 1
        audit.record(
            db, "tenant.domain_activated" if active else "tenant.domain_disabled", "tenant",
            actor_kind="platform", tenant_id=tenant_id, actor_user_id=actor_id,
            entity_id=tenant_id, changes={"hostname": hostname, "reason": reason},
        )  # fmt: skip
        return tenant_id
