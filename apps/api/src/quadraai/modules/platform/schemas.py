import re
from datetime import date, datetime
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, EmailStr, Field, model_validator

from quadraai.core.schemas import Cents, Input, Name, Output
from quadraai.modules.domains.hostnames import RESERVED_SLUGS
from quadraai.modules.settings.schemas import Timezone


def _slug(value: str) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,38}[a-z0-9]", value) or "--" in value:
        raise ValueError("Use de 3 a 40 letras minúsculas, números ou hifens.")
    if value in RESERVED_SLUGS:
        raise ValueError("Esse endereço é reservado. Escolha outro.")
    return value


LimitValue = Annotated[int, Field(ge=1, le=100_000)]


class PlanLimits(Input):
    """Nulo é sem limite."""

    active_courts: LimitValue | None
    staff_users: LimitValue | None


class PlanInput(Input):
    name: Name
    description: Annotated[str, Field(max_length=200)] = ""
    # Nulo enquanto o preço não estiver definido. Só vale para contratos novos.
    price_cents: Cents | None
    # Fora de venda, continua valendo para quem já o tem.
    is_active: bool = True
    modules: Annotated[list[Annotated[str, Field(max_length=40)]], Field(max_length=50)]
    limits: PlanLimits


class UpdatePlanInput(PlanInput):
    version: Annotated[int, Field(ge=1)]


class PlanLimitsOutput(Output):
    active_courts: int | None
    staff_users: int | None


class PlanOutput(Output):
    id: UUID
    code: str
    name: str
    description: str
    price_cents: int | None
    is_active: bool
    modules: list[str]
    limits: PlanLimitsOutput
    # Arenas com o plano contratado.
    arenas: int
    version: int


class PlanModuleOutput(Output):
    key: str
    name: str
    description: str
    depends_on: str | None
    # Falso enquanto o recurso está em desenvolvimento.
    released: bool


class CreateTenantInput(Input):
    name: Annotated[str, Field(min_length=2, max_length=80)]
    slug: Annotated[str, AfterValidator(_slug)]
    plan_id: UUID
    timezone: Timezone = "America/Sao_Paulo"
    owner_email: Annotated[EmailStr, AfterValidator(str.lower)]


class ReasonInput(Input):
    reason: Annotated[str, Field(min_length=3, max_length=300)]


class SuspendInput(ReasonInput):
    password: Annotated[str, Field(min_length=1, max_length=200)]


class OwnerInvitationInput(Input):
    email: Annotated[EmailStr, AfterValidator(str.lower)]
    password: Annotated[str, Field(min_length=1, max_length=200)]


SubscriptionStatus = Literal["trialing", "active", "past_due"]
Situation = Literal["current", "overdue", "trialing", "trial_ended"]


class SubscriptionInput(Input):
    """O contrato inteiro. O preço não acompanha a troca de plano sozinho."""

    version: Annotated[int, Field(ge=1)]
    plan_id: UUID
    status: SubscriptionStatus
    contracted_price_cents: Cents | None
    current_period_end: date | None
    trial_ends_on: date | None
    # A arena não vê este texto.
    internal_note: Annotated[str, Field(max_length=1000)] | None

    @model_validator(mode="after")
    def _one_deadline(self) -> Self:
        # Cada situação usa uma data só. A outra não fica guardada para confundir depois.
        if self.status == "trialing":
            self.current_period_end = None
        else:
            self.trial_ends_on = None
        self.internal_note = self.internal_note or None
        return self


class SubscriptionDetail(Output):
    plan_id: UUID
    status: str
    situation: Situation
    contracted_price_cents: int | None
    current_period_end: date | None
    trial_ends_on: date | None
    internal_note: str | None
    version: int


class SubscriptionItem(Output):
    tenant_id: UUID
    tenant_name: str
    tenant_slug: str
    tenant_status: str
    plan_name: str
    situation: Situation
    contracted_price_cents: int | None
    # O fim do teste ou o próximo vencimento.
    due_on: date | None


class SubscriptionPage(Output):
    items: list[SubscriptionItem]
    next_offset: int | None


class ReservationTotals(Output):
    """Jogos que aconteceram no período, sem cancelados, recusados e expirados."""

    total: int
    # No período de mesmo tamanho logo antes.
    previous: int
    online: int
    staff: int
    recurring: int
    # Quantas arenas tiveram ao menos um.
    arenas: int


class MetricsOutput(Output):
    # Por mês, sem testes nem arenas suspensas.
    revenue_cents: int
    paying: int
    without_price: int
    current: int
    overdue: int
    trialing: int
    trial_ended: int


class FeatureInput(ReasonInput):
    """Exceção para um módulo (com effect) ou para um limite (com limit_value)."""

    module_key: Annotated[str, Field(max_length=40)] | None = None
    effect: Literal["grant", "deny"] | None = None
    limit_key: Literal["active_courts", "staff_users"] | None = None
    # Nulo com limit_key é sem limite.
    limit_value: Annotated[int, Field(ge=0, le=100_000)] | None = None
    expires_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def _one_subject(self) -> Self:
        if (self.module_key is None) == (self.limit_key is None):
            raise ValueError("Escolha um módulo ou um limite.")
        if (self.module_key is None) != (self.effect is None):
            raise ValueError("Escolha entre liberar e bloquear o módulo.")
        if self.module_key and self.limit_value is not None:
            raise ValueError("Um módulo não tem valor de limite.")
        return self


class FeatureOutput(Output):
    id: UUID
    module_key: str | None
    effect: Literal["grant", "deny"] | None
    limit_key: str | None
    limit_value: int | None
    expires_at: datetime | None
    reason: str
    created_at: datetime


class ModuleRightOutput(Output):
    key: str
    name: str
    in_plan: bool
    # O que vale agora, com o plano e a exceção.
    available: bool
    enabled: bool
    released: bool
    exception: FeatureOutput | None


class LimitRightOutput(Output):
    key: str
    in_plan: int | None
    limit: int | None
    used: int
    exception: FeatureOutput | None


class EntitlementsOutput(Output):
    modules: list[ModuleRightOutput]
    limits: list[LimitRightOutput]


class TenantListItem(Output):
    id: UUID
    slug: str
    name: str
    status: str
    plan_name: str | None
    subscription_status: str | None
    has_owner: bool
    created_at: datetime


class TenantPage(Output):
    items: list[TenantListItem]
    next_cursor: UUID | None


class TenantCounts(Output):
    active: int
    suspended: int
    cancelled: int
    without_owner: int


class DomainOutput(Output):
    id: UUID
    hostname: str
    url: str
    kind: str
    status: str
    is_primary: bool


class DomainItem(DomainOutput):
    tenant_id: UUID
    tenant_name: str
    created_at: datetime


class DomainPage(Output):
    items: list[DomainItem]
    next_cursor: UUID | None


class OwnerInvitationOutput(Output):
    email: str
    expires_at: datetime


class HistoryItem(Output):
    id: UUID
    action: str
    reason: str | None
    # O que a ação mudou. Em contratos e planos, {campo: [antes, depois]}.
    changes: dict[str, Any]
    created_at: datetime


class TenantDetail(TenantListItem):
    subscription: SubscriptionDetail | None
    timezone: str
    published_at: datetime | None
    owners_active: int
    owner_invitation: OwnerInvitationOutput | None
    domains: list[DomainOutput]
    history: list[HistoryItem]


TenantStatus = Literal["active", "suspended", "cancelled"]
DomainStatus = Literal[
    "pending_verification", "verified", "provisioning", "active", "degraded", "failed", "disabled"
]
