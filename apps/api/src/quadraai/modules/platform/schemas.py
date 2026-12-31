import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import available_timezones

from pydantic import AfterValidator, EmailStr, Field

from quadraai.core.schemas import Input, Output
from quadraai.modules.domains.hostnames import RESERVED_SLUGS


def _slug(value: str) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,38}[a-z0-9]", value) or "--" in value:
        raise ValueError("Use de 3 a 40 letras minúsculas, números ou hifens.")
    if value in RESERVED_SLUGS:
        raise ValueError("Esse endereço é reservado. Escolha outro.")
    return value


def _timezone(value: str) -> str:
    if value not in available_timezones():
        raise ValueError("Escolha um fuso horário da lista.")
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
    timezone: Annotated[str, AfterValidator(_timezone)] = "America/Sao_Paulo"
    owner_email: Annotated[EmailStr, AfterValidator(str.lower)]


class ReasonInput(Input):
    reason: Annotated[str, Field(min_length=3, max_length=300)]


class SuspendInput(ReasonInput):
    password: Annotated[str, Field(min_length=1, max_length=200)]


class OwnerInvitationInput(Input):
    email: Annotated[EmailStr, AfterValidator(str.lower)]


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
