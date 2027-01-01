"""Dados da arena, identidade visual, módulos e assinatura."""

from collections.abc import Set
from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from quadraai.core.errors import ApiError, not_found
from quadraai.core.scope import Scope
from quadraai.modules.catalog import media
from quadraai.modules.platform.models import Plan, Subscription, Tenant, TenantModule
from quadraai.modules.settings import entitlements, setup
from quadraai.modules.settings.changes import diff, edit, lock_tenant, record
from quadraai.modules.settings.models import TenantBranding, TenantSettings
from quadraai.modules.settings.schemas import (
    BrandingFields,
    UpdateBrandingInput,
    UpdateSettingsInput,
)

# Estes campos moram em tenants, porque existem desde a criação da arena.
_TENANT_FIELDS = ("name", "timezone", "legal_name", "document")


def get_settings(scope: Scope) -> tuple[Tenant, TenantSettings]:
    tenant, settings = scope.db.execute(
        select(Tenant, TenantSettings)
        .join(TenantSettings, TenantSettings.tenant_id == Tenant.id)
        .where(Tenant.id == scope.tenant_id)
        .execution_options(populate_existing=True)
    ).one()
    return tenant, settings


def update_settings(scope: Scope, data: UpdateSettingsInput) -> None:
    lock_tenant(scope)
    tenant, settings = get_settings(scope)
    values = data.model_dump(exclude={"version", "social_links"})
    values["social_links"] = data.social_links.model_dump(exclude_none=True)
    own = {key: values.pop(key) for key in _TENANT_FIELDS}
    changed = diff({key: getattr(tenant, key) for key in own}, own)
    edit(
        scope, settings, values, version=data.version, related=changed,
        action="settings.updated", entity_type="settings",
    )  # fmt: skip
    for key in changed:
        setattr(tenant, key, own[key])
    scope.db.flush()


def get_seo(scope: Scope) -> TenantSettings:
    return get_settings(scope)[1]


def update_seo(scope: Scope, values: dict[str, Any], version: int) -> TenantSettings:
    """Os textos de busca moram em tenant_settings e dividem a versão com os dados da arena."""
    lock_tenant(scope)
    settings = get_seo(scope)
    media.require_ready(scope, {"seo_image_id": values.get("seo_image_id")}, kinds=("photo",))
    edit(scope, settings, values, version=version, action="seo.updated", entity_type="settings")
    return settings


def get_branding(scope: Scope) -> TenantBranding:
    return scope.db.scalars(
        select(TenantBranding)
        .where(TenantBranding.tenant_id == scope.tenant_id)
        .execution_options(populate_existing=True)
    ).one()


def check_branding(scope: Scope, data: BrandingFields) -> None:
    media.require_ready(scope, {"logo_media_id": data.logo_media_id}, kinds=("logo",))
    media.require_ready(scope, {"favicon_media_id": data.favicon_media_id}, kinds=("favicon",))


def update_branding(scope: Scope, data: UpdateBrandingInput) -> TenantBranding:
    lock_tenant(scope)
    branding = get_branding(scope)
    check_branding(scope, data)
    edit(
        scope, branding, data.model_dump(exclude={"version"}), version=data.version,
        action="branding.updated", entity_type="branding",
    )  # fmt: skip
    return branding


# Módulos ----------------------------------------------------------------------------------


def list_modules(scope: Scope) -> list[entitlements.ModuleState]:
    return list(entitlements.module_states(scope.db, scope.tenant_id).values())


def list_setup(scope: Scope, permissions: Set[str]) -> list[setup.SetupStep]:
    return setup.steps(entitlements.setup_facts(scope.db, scope.tenant_id), permissions)


def set_module(scope: Scope, key: str, enabled: bool) -> entitlements.ModuleState:
    lock_tenant(scope)
    states = entitlements.module_states(scope.db, scope.tenant_id, with_pending=False)
    state = states.get(key)
    if state is None:
        raise not_found()
    if enabled:
        if not state.available:
            raise ApiError(403, "module_not_in_plan", f"{state.name} não faz parte do seu plano.")
        if state.depends_on and not states[state.depends_on].effective:
            base = states[state.depends_on].name
            raise ApiError(422, "module_not_ready", f"Ative {base} antes de {state.name}.")
    if enabled != state.enabled:
        values = {"enabled": enabled, "updated_by": scope.actor_id}
        scope.db.execute(
            insert(TenantModule)
            .values(tenant_id=scope.tenant_id, module_key=key, **values)
            .on_conflict_do_update(
                index_elements=["tenant_id", "module_key"],
                set_=values | {"updated_at": func.now()},
            )
        )
        record(
            scope, "module.enabled" if enabled else "module.disabled", "module",
            changes={"module": key, "enabled": [state.enabled, enabled]},
        )  # fmt: skip
    return entitlements.module_states(scope.db, scope.tenant_id)[key]


# Assinatura -------------------------------------------------------------------------------


@dataclass(frozen=True)
class SubscriptionView:
    plan_name: str
    plan_description: str
    status: str
    contracted_price_cents: int | None
    trial_ends_on: date | None
    limits: list[entitlements.LimitState]


def limits(db: Session, tenant_id: UUID) -> list[entitlements.LimitState]:
    return [entitlements.limit_state(db, tenant_id, key) for key in entitlements.LIMIT_KEYS]


def get_subscription(scope: Scope) -> SubscriptionView:
    row = scope.db.execute(
        select(Subscription, Plan)
        .join(Plan, Plan.id == Subscription.plan_id)
        .where(Subscription.tenant_id == scope.tenant_id, Subscription.status != "cancelled")
    ).one_or_none()
    if row is None:
        raise not_found()
    subscription, plan = row
    return SubscriptionView(
        plan_name=plan.name,
        plan_description=plan.description,
        status=subscription.status,
        contracted_price_cents=subscription.contracted_price_cents,
        trial_ends_on=subscription.trial_ends_on,
        limits=limits(scope.db, scope.tenant_id),
    )
