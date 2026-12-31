from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, EmailStr, Field

from quadraai.core.schemas import Input, Output, Patch
from quadraai.core.security import check_password_strength
from quadraai.modules.settings.schemas import LimitOutput

Email = Annotated[EmailStr, AfterValidator(str.lower), Field(max_length=254)]
NewPassword = Annotated[str, Field(max_length=200), AfterValidator(check_password_strength)]
Password = Annotated[str, Field(min_length=1, max_length=200)]
Token = Annotated[str, Field(min_length=20, max_length=100)]


class LoginInput(Input):
    email: Email
    password: Password


class TotpInput(Input):
    challenge: Annotated[str, Field(max_length=1000)]
    code: Annotated[str, Field(pattern=r"^\d{6}$")]


class LoginOutput(Output):
    access_token: str | None = None
    expires_in: int | None = None
    # Preenchido quando falta o segundo fator.
    mfa_challenge: str | None = None


class SessionOutput(Output):
    access_token: str
    expires_in: int


class ForgotPasswordInput(Input):
    email: Email


class ResetPasswordInput(Input):
    token: Token
    password: NewPassword


class InvitationTokenInput(Input):
    token: Token


class InvitationPreviewOutput(Output):
    tenant_name: str
    email: str
    has_account: bool


class AcceptInvitationInput(Input):
    token: Token
    name: Annotated[str, Field(min_length=2, max_length=120)] | None = None
    password: Password


class TenantSummary(Output):
    id: UUID
    slug: str
    name: str
    status: str


class MeOutput(Output):
    id: UUID
    name: str
    email: str
    is_platform_admin: bool
    tenants: list[TenantSummary]


class RoleSummary(Output):
    id: UUID
    key: str | None
    name: str


class RoleOutput(RoleSummary):
    is_locked: bool
    permissions: list[str]
    version: int


class PermissionOutput(Output):
    key: str
    description: str
    area: str


RoleName = Annotated[str, Field(min_length=2, max_length=60)]
PermissionKeys = Annotated[list[str], Field(min_length=1, max_length=50)]


class CreateRoleInput(Input):
    name: RoleName
    permissions: PermissionKeys


class UpdateRoleInput(Patch):
    name: RoleName | None = None
    permissions: PermissionKeys | None = None


class TenantContextOutput(Output):
    tenant: TenantSummary
    timezone: str
    published_at: datetime | None
    public_url: str | None
    role: RoleSummary
    permissions: list[str]
    # Chaves dos módulos disponíveis, ativados e com a dependência em uso.
    modules: list[str]
    limits: list[LimitOutput]


class StaffOutput(Output):
    id: UUID
    name: str
    email: str
    status: str
    role: RoleSummary
    is_you: bool


class InvitationOutput(Output):
    id: UUID
    email: str
    role_id: UUID
    expires_at: datetime


class StaffListOutput(Output):
    members: list[StaffOutput]
    invitations: list[InvitationOutput]


class InviteStaffInput(Input):
    email: Email
    role_id: UUID


class UpdateStaffInput(Input):
    role_id: UUID | None = None
    status: Literal["active", "disabled"] | None = None


class AuditLogOutput(Output):
    id: UUID
    action: str
    entity_type: str
    entity_id: UUID | None
    actor_kind: str
    actor_user_id: UUID | None
    changes: dict[str, object]
    created_at: datetime


class AuditLogPage(Output):
    items: list[AuditLogOutput]
    # Nome de cada id citado, como quem mudou, a quadra ou a função. Os apagados ficam de fora.
    names: dict[str, str]
    next_cursor: UUID | None
