from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Cookie, Depends, Query, Request, Response

from quadraai.core import rate_limit
from quadraai.core.config import get_settings
from quadraai.core.errors import ApiError
from quadraai.modules.audit import service as audit
from quadraai.modules.domains import service as domains
from quadraai.modules.identity import auth_service, service
from quadraai.modules.identity.dependencies import (
    ClientInfo,
    CurrentUser,
    TenantContext,
    member,
    require,
)
from quadraai.modules.identity.models import Role
from quadraai.modules.identity.schemas import (
    AcceptInvitationInput,
    AuditLogOutput,
    AuditLogPage,
    CreateRoleInput,
    ForgotPasswordInput,
    InvitationOutput,
    InvitationPreviewOutput,
    InvitationTokenInput,
    InviteStaffInput,
    LoginInput,
    LoginOutput,
    MeOutput,
    PermissionOutput,
    ResetPasswordInput,
    RoleOutput,
    RoleSummary,
    SessionOutput,
    StaffListOutput,
    StaffOutput,
    TenantContextOutput,
    TenantSummary,
    TotpInput,
    UpdateRoleInput,
    UpdateStaffInput,
)
from quadraai.modules.settings import entitlements
from quadraai.modules.settings import service as settings
from quadraai.modules.settings.schemas import LimitOutput

auth_router = APIRouter(prefix="/api/v1", tags=["auth"])
tenant_router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["painel"])

COOKIE = get_settings().refresh_cookie_name
RefreshCookie = Annotated[str | None, Cookie(alias=COOKIE)]


def _set_cookie(response: Response, session: auth_service.IssuedSession) -> None:
    response.set_cookie(
        COOKIE,
        session.refresh_token,
        max_age=session.max_age,
        path="/",
        httponly=True,
        secure=get_settings().cookie_secure,
        samesite="strict",
    )


def _session_output(session: auth_service.IssuedSession) -> SessionOutput:
    return SessionOutput(
        access_token=session.access_token, expires_in=get_settings().access_token_seconds
    )


def _check_origin(request: Request) -> None:
    # Subdomínios de arenas são o mesmo site do painel, então SameSite não basta.
    if request.headers.get("origin") != get_settings().dashboard_url:
        raise ApiError(403, "invalid_origin", "Origem não permitida.")


@auth_router.post("/auth/login")
def login(body: LoginInput, response: Response, client: ClientInfo) -> LoginOutput:
    """Entra com e-mail e senha. Super Admin recebe um desafio de segundo fator."""
    limit = get_settings().login_ip_limit
    rate_limit.hit("login-ip", client.ip or "?", limit=limit, window_seconds=300)
    rate_limit.hit("login-email", body.email, limit=10, window_seconds=900)
    result = auth_service.login(body.email, body.password, client)
    if isinstance(result, auth_service.MfaRequired):
        return LoginOutput(mfa_challenge=result.challenge)
    _set_cookie(response, result)
    return LoginOutput(**_session_output(result).model_dump())


@auth_router.post("/auth/login/totp")
def login_totp(body: TotpInput, response: Response, client: ClientInfo) -> SessionOutput:
    """Conclui a entrada com o código do segundo fator."""
    rate_limit.hit("totp-ip", client.ip or "?", limit=10, window_seconds=300)
    rate_limit.hit("totp-challenge", body.challenge, limit=5, window_seconds=300)
    session = auth_service.login_with_totp(body.challenge, body.code, client)
    _set_cookie(response, session)
    return _session_output(session)


@auth_router.post("/auth/refresh", dependencies=[Depends(_check_origin)])
def refresh(response: Response, client: ClientInfo, token: RefreshCookie = None) -> SessionOutput:
    """Renova a sessão pelo cookie."""
    if not token:
        raise ApiError(401, "unauthenticated", "Entre para continuar.")
    session = auth_service.refresh(token, client)
    _set_cookie(response, session)
    return _session_output(session)


@auth_router.post("/auth/logout", status_code=204, dependencies=[Depends(_check_origin)])
def logout(response: Response, token: RefreshCookie = None) -> None:
    """Encerra a sessão."""
    if token:
        auth_service.logout(token)
    response.delete_cookie(
        COOKIE, path="/", httponly=True, secure=get_settings().cookie_secure, samesite="strict"
    )


@auth_router.post("/auth/password/forgot", status_code=202)
def forgot_password(body: ForgotPasswordInput, client: ClientInfo) -> None:
    """Envia o link de nova senha. A resposta é igual para e-mail desconhecido."""
    rate_limit.hit("forgot-ip", client.ip or "?", limit=10, window_seconds=900)
    rate_limit.hit("forgot-email", body.email, limit=3, window_seconds=900)
    rate_limit.hit("forgot-email-day", body.email, limit=10, window_seconds=86400)
    auth_service.request_password_reset(body.email)


@auth_router.post("/auth/password/reset", status_code=204)
def reset_password(body: ResetPasswordInput, client: ClientInfo) -> None:
    """Define a nova senha com o link recebido."""
    rate_limit.hit("reset-ip", client.ip or "?", limit=10, window_seconds=900)
    auth_service.reset_password(body.token, body.password)


# O token do convite vai no corpo, para não aparecer em logs de acesso.
@auth_router.post("/auth/invitations/preview")
def preview_invitation(body: InvitationTokenInput, client: ClientInfo) -> InvitationPreviewOutput:
    """Mostra de qual arena é o convite."""
    rate_limit.hit("invite-ip", client.ip or "?", limit=30, window_seconds=900)
    return InvitationPreviewOutput.model_validate(service.preview_invitation(body.token))


@auth_router.post("/auth/invitations/accept", status_code=204)
def accept_invitation(body: AcceptInvitationInput, client: ClientInfo) -> None:
    """Aceita o convite e cria a conta, se ainda não existir."""
    rate_limit.hit("invite-ip", client.ip or "?", limit=30, window_seconds=900)
    service.accept_invitation(body.token, body.name, body.password)


@auth_router.get("/me")
def me(claims: CurrentUser) -> MeOutput:
    """Quem está na sessão e as arenas em que trabalha."""
    user, tenants = service.list_memberships(claims.user_id)
    return MeOutput(
        id=user.id,
        name=user.name,
        email=user.email,
        is_platform_admin=auth_service.is_platform_session(claims),
        tenants=[TenantSummary.model_validate(tenant) for tenant in tenants],
    )


# Painel -----------------------------------------------------------------------------------


@tenant_router.get("/context")
def context(ctx: Annotated[TenantContext, Depends(member())]) -> TenantContextOutput:
    """O que o painel precisa para abrir: arena, função, permissões, módulos e limites."""
    tenant, role = ctx.membership.tenant, ctx.membership.role
    return TenantContextOutput(
        tenant=TenantSummary.model_validate(tenant),
        timezone=tenant.timezone,
        published_at=tenant.published_at,
        public_url=domains.primary_url(ctx.db, tenant.id),
        role=RoleSummary.model_validate(role),
        permissions=sorted(ctx.membership.permissions),
        modules=[
            state.key
            for state in entitlements.module_states(ctx.db, tenant.id, with_pending=False).values()
            if state.effective
        ],
        limits=[LimitOutput.model_validate(item) for item in settings.limits(ctx.db, tenant.id)],
    )


StaffManager = Annotated[TenantContext, Depends(require("staff.manage"))]


def _staff_output(ctx: TenantContext, item: service.StaffMember) -> StaffOutput:
    return StaffOutput(
        id=item.membership.id,
        name=item.user.name,
        email=item.user.email,
        status=item.membership.status,
        role=RoleSummary.model_validate(item.role),
        is_you=item.user.id == ctx.user_id,
    )


@tenant_router.get("/staff")
def list_staff(ctx: StaffManager) -> StaffListOutput:
    """Pessoas da equipe e convites em aberto."""
    return StaffListOutput(
        members=[_staff_output(ctx, m) for m in service.list_staff(ctx.db, ctx.tenant_id)],
        invitations=[
            InvitationOutput.model_validate(invitation)
            for invitation in service.list_invitations(ctx.db, ctx.tenant_id)
        ],
    )


@tenant_router.post("/staff/invitations", status_code=201)
def invite_staff(body: InviteStaffInput, ctx: StaffManager) -> InvitationOutput:
    """Convida uma pessoa. O convite ocupa uma vaga do plano."""
    rate_limit.hit("invite-tenant", str(ctx.tenant_id), limit=50, window_seconds=3600)
    return InvitationOutput.model_validate(
        service.invite_staff(ctx.db, ctx.membership, ctx.user_id, body.email, body.role_id)
    )


@tenant_router.delete("/staff/invitations/{invitation_id}", status_code=204)
def revoke_invitation(invitation_id: UUID, ctx: StaffManager) -> None:
    """Cancela um convite em aberto."""
    service.revoke_invitation(ctx.db, ctx.membership, ctx.user_id, invitation_id)


@tenant_router.patch("/staff/{staff_id}")
def update_staff(staff_id: UUID, body: UpdateStaffInput, ctx: StaffManager) -> StaffOutput:
    """Muda a função ou o acesso de uma pessoa."""
    updated = service.update_staff(
        ctx.db, ctx.membership, ctx.user_id, staff_id, role_id=body.role_id, status=body.status
    )
    return _staff_output(ctx, updated)


@tenant_router.get("/roles")
def list_roles(ctx: StaffManager) -> list[RoleOutput]:
    """Funções da equipe e suas permissões."""
    return [_role_output(*item) for item in service.list_roles(ctx.db, ctx.tenant_id)]


def _role_output(role: Role, permissions: list[str]) -> RoleOutput:
    return RoleOutput(
        id=role.id,
        key=role.key,
        name=role.name,
        is_locked=role.is_locked,
        permissions=permissions,
        version=role.version,
    )


def _one_role(ctx: TenantContext, role: Role) -> RoleOutput:
    found = dict(service.list_roles(ctx.db, ctx.tenant_id))
    return _role_output(role, found[role])


@tenant_router.get("/permissions")
def list_permissions(ctx: StaffManager) -> list[PermissionOutput]:
    """Permissões que uma função pode ter."""
    return [PermissionOutput.model_validate(item) for item in service.list_permissions(ctx.db)]


# Funções além dos modelos fazem parte do módulo. Editar os modelos vale em todos os planos.
@tenant_router.post("/roles", status_code=201)
def create_role(
    body: CreateRoleInput,
    ctx: Annotated[TenantContext, Depends(require("staff.manage", module="staff"))],
) -> RoleOutput:
    """Cria uma função com permissões que você também tem."""
    return _one_role(
        ctx, service.create_role(ctx.scope, ctx.membership, body.name, body.permissions)
    )


@tenant_router.patch("/roles/{role_id}")
def update_role(role_id: UUID, body: UpdateRoleInput, ctx: StaffManager) -> RoleOutput:
    """Altera nome ou permissões de uma função."""
    return _one_role(ctx, service.update_role(ctx.scope, ctx.membership, role_id, body))


@tenant_router.delete("/roles/{role_id}", status_code=204)
def delete_role(role_id: UUID, ctx: StaffManager) -> None:
    """Apaga uma função própria que ninguém usa."""
    service.delete_role(ctx.scope, ctx.membership, role_id)


@tenant_router.get("/audit-logs")
def list_audit_logs(
    ctx: Annotated[TenantContext, Depends(require("audit.read"))],
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AuditLogPage:
    """Histórico de alterações, do mais recente ao mais antigo."""
    items = audit.list_for_tenant(ctx.db, ctx.tenant_id, before=cursor, limit=limit)
    return AuditLogPage(
        items=[_audit_output(item) for item in items],
        names=audit.names(
            ctx.db,
            ctx.tenant_id,
            items,
            customers="customers.read" in ctx.membership.permissions,
        ),
        next_cursor=items[-1].id if len(items) == limit else None,
    )


def _audit_output(item: object) -> AuditLogOutput:
    entry = AuditLogOutput.model_validate(item)
    if entry.actor_kind != "platform":
        return entry
    # A arena vê o que a plataforma fez, mas não a anotação interna nem quem fez.
    return entry.model_copy(update={"changes": {}, "actor_user_id": None})
