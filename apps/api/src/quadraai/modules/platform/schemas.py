import re
from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, EmailStr, Field, model_validator

from quadraai.core.schemas import Input, Output
from quadraai.modules.domains.hostnames import RESERVED_SLUGS
from quadraai.modules.settings.schemas import Timezone


def _slug(value: str) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,38}[a-z0-9]", value) or "--" in value:
        raise ValueError("Use de 3 a 40 letras minúsculas, números ou hifens.")
    if value in RESERVED_SLUGS:
        raise ValueError("Esse endereço é reservado. Escolha outro.")
    return value


class PlanOutput(Output):
    id: UUID
    code: str
    name: str
    description: str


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


class ChangePlanInput(Input):
    plan_id: UUID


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
    hostname: str
    url: str
    kind: str
    status: str
    is_primary: bool


class OwnerInvitationOutput(Output):
    email: str
    expires_at: datetime


class HistoryItem(Output):
    id: UUID
    action: str
    reason: str | None
    created_at: datetime


class TenantDetail(TenantListItem):
    timezone: str
    published_at: datetime | None
    owners_active: int
    owner_invitation: OwnerInvitationOutput | None
    domains: list[DomainOutput]
    history: list[HistoryItem]


TenantStatus = Literal["active", "suspended", "cancelled"]
