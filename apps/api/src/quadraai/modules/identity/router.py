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
from quadraai.modules.identity.schemas import (
    AcceptInvitationInput,
    AuditLogOutput,
    AuditLogPage,
    ForgotPasswordInput,
    InvitationOutput,
    InvitationPreviewOutput,
    InvitationTokenInput,
    InviteStaffInput,
    LoginInput,
    LoginOutput,
    MeOutput,
    ResetPasswordInput,
    RoleOutput,
    RoleSummary,
    SessionOutput,
    StaffListOutput,
    StaffOutput,
    TenantContextOutput,
    TenantSummary,
    TotpInput,
    UpdateStaffInput,
)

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
    rate_limit.hit("login-ip", client.ip or "?", limit=30, window_seconds=300)
    rate_limit.hit("login-email", body.email, limit=10, window_seconds=900)
    result = auth_service.login(body.email, body.password, client)
    if isinstance(result, auth_service.MfaRequired):
        return LoginOutput(mfa_challenge=result.challenge)
    _set_cookie(response, result)
    return LoginOutput(**_session_output(result).model_dump())


@auth_router.post("/auth/login/totp")
def login_totp(body: TotpInput, response: Response, client: ClientInfo) -> SessionOutput:
    rate_limit.hit("totp-ip", client.ip or "?", limit=10, window_seconds=300)
    rate_limit.hit("totp-challenge", body.challenge, limit=5, window_seconds=300)
    session = auth_service.login_with_totp(body.challenge, body.code, client)
    _set_cookie(response, session)
    return _session_output(session)


@auth_router.post("/auth/refresh", dependencies=[Depends(_check_origin)])
def refresh(response: Response, client: ClientInfo, token: RefreshCookie = None) -> SessionOutput:
    if not token:
        raise ApiError(401, "unauthenticated", "Entre para continuar.")
    session = auth_service.refresh(token, client)
    _set_cookie(response, session)
    return _session_output(session)


@auth_router.post("/auth/logout", status_code=204, dependencies=[Depends(_check_origin)])
def logout(response: Response, token: RefreshCookie = None) -> None:
    if token:
        auth_service.logout(token)
    response.delete_cookie(
        COOKIE, path="/", httponly=True, secure=get_settings().cookie_secure, samesite="strict"
    )


@auth_router.post("/auth/password/forgot", status_code=202)
def forgot_password(body: ForgotPasswordInput, client: ClientInfo) -> None:
    rate_limit.hit("forgot-ip", client.ip or "?", limit=10, window_seconds=900)
    rate_limit.hit("forgot-email", body.email, limit=3, window_seconds=900)
    auth_service.request_password_reset(body.email)


@auth_router.post("/auth/password/reset", status_code=204)
def reset_password(body: ResetPasswordInput, client: ClientInfo) -> None:
    rate_limit.hit("reset-ip", client.ip or "?", limit=10, window_seconds=900)
    auth_service.reset_password(body.token, body.password)


# O token do convite vai no corpo, para não aparecer em logs de acesso.
@auth_router.post("/auth/invitations/preview")
def preview_invitation(body: InvitationTokenInput, client: ClientInfo) -> InvitationPreviewOutput:
    rate_limit.hit("invite-ip", client.ip or "?", limit=30, window_seconds=900)
    return InvitationPreviewOutput.model_validate(service.preview_invitation(body.token))


@auth_router.post("/auth/invitations/accept", status_code=204)
def accept_invitation(body: AcceptInvitationInput, client: ClientInfo) -> None:
    rate_limit.hit("invite-ip", client.ip or "?", limit=30, window_seconds=900)
    service.accept_invitation(body.token, body.name, body.password)


@auth_router.get("/me")
def me(claims: CurrentUser) -> MeOutput:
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
    tenant, role = ctx.membership.tenant, ctx.membership.role
    return TenantContextOutput(
        tenant=TenantSummary.model_validate(tenant),
        timezone=tenant.timezone,
        published_at=tenant.published_at,
        public_url=domains.primary_url(ctx.db, tenant.id),
        role=RoleSummary.model_validate(role),
        permissions=sorted(ctx.membership.permissions),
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
    return StaffListOutput(
        members=[_staff_output(ctx, m) for m in service.list_staff(ctx.db, ctx.tenant_id)],
        invitations=[
            InvitationOutput.model_validate(invitation)
            for invitation in service.list_invitations(ctx.db, ctx.tenant_id)
        ],
    )


@tenant_router.post("/staff/invitations", status_code=201)
def invite_staff(body: InviteStaffInput, ctx: StaffManager) -> InvitationOutput:
    rate_limit.hit("invite-tenant", str(ctx.tenant_id), limit=50, window_seconds=3600)
    return InvitationOutput.model_validate(
        service.invite_staff(ctx.db, ctx.membership, ctx.user_id, body.email, body.role_id)
    )


@tenant_router.delete("/staff/invitations/{invitation_id}", status_code=204)
def revoke_invitation(invitation_id: UUID, ctx: StaffManager) -> None:
    service.revoke_invitation(ctx.db, ctx.tenant_id, ctx.user_id, invitation_id)


@tenant_router.patch("/staff/{staff_id}")
def update_staff(staff_id: UUID, body: UpdateStaffInput, ctx: StaffManager) -> StaffOutput:
    updated = service.update_staff(
        ctx.db, ctx.membership, ctx.user_id, staff_id, role_id=body.role_id, status=body.status
    )
    return _staff_output(ctx, updated)


@tenant_router.get("/roles")
def list_roles(ctx: StaffManager) -> list[RoleOutput]:
    return [
        RoleOutput(
            id=role.id,
            key=role.key,
            name=role.name,
            is_locked=role.is_locked,
            permissions=permissions,
        )
        for role, permissions in service.list_roles(ctx.db, ctx.tenant_id)
    ]


@tenant_router.get("/audit-logs")
def list_audit_logs(
    ctx: Annotated[TenantContext, Depends(require("audit.read"))],
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AuditLogPage:
    items = audit.list_for_tenant(ctx.db, ctx.tenant_id, before=cursor, limit=limit)
    return AuditLogPage(
        items=[_audit_output(item) for item in items],
        next_cursor=items[-1].id if len(items) == limit else None,
    )


def _audit_output(item: object) -> AuditLogOutput:
    entry = AuditLogOutput.model_validate(item)
    if entry.actor_kind != "platform":
        return entry
    # A arena vê o que a plataforma fez, mas não a anotação interna nem quem fez.
    return entry.model_copy(update={"changes": {}, "actor_user_id": None})
