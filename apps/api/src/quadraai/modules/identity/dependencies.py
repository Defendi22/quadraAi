"""Autenticação e autorização das rotas.

Toda rota do painel usa require(permissão) ou member(). Um teste percorre as rotas
e falha se alguma não declarar uma das duas.
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from ipaddress import ip_address
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from quadraai.core.db import transaction
from quadraai.core.errors import ApiError, not_found
from quadraai.core.logging import logger
from quadraai.core.scope import Scope
from quadraai.core.security import AccessClaims, read_access_token
from quadraai.modules.identity import service
from quadraai.modules.identity.auth_service import Client, active_session, is_platform_session
from quadraai.modules.settings import entitlements

_bearer = HTTPBearer(auto_error=False)


def client_info(request: Request) -> Client:
    # O Nginx sempre sobrescreve X-Real-IP, e a API não é exposta fora da rede interna.
    raw = request.headers.get("x-real-ip") or (request.client.host if request.client else "")
    try:
        ip = str(ip_address(raw))
    except ValueError:
        ip = None
    return Client(ip, request.headers.get("user-agent"))


ClientInfo = Annotated[Client, Depends(client_info)]


def _unauthenticated() -> ApiError:
    return ApiError(401, "unauthenticated", "Entre para continuar.")


def current_claims(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> AccessClaims:
    claims = read_access_token(credentials.credentials) if credentials else None
    if claims is None:
        raise _unauthenticated()
    with transaction("api", user_id=claims.user_id) as db:
        if active_session(db, claims) is None:
            raise _unauthenticated()
    return claims


CurrentUser = Annotated[AccessClaims, Depends(current_claims)]


@dataclass(frozen=True)
class TenantContext:
    db: Session
    user_id: UUID
    membership: service.Membership

    @property
    def tenant_id(self) -> UUID:
        return self.membership.tenant.id

    @property
    def scope(self) -> Scope:
        return Scope(self.db, self.tenant_id, self.user_id)


def _tenant_context(
    tenant_id: UUID, request: Request, claims: CurrentUser
) -> Iterator[TenantContext]:
    with transaction("api", user_id=claims.user_id) as db:
        membership = service.load_membership(db, tenant_id, claims.user_id)
        request.state.tenant_id = tenant_id
        if membership.tenant.status == "suspended" and request.method not in ("GET", "HEAD"):
            raise ApiError(
                403, "tenant_suspended", "Este estabelecimento está suspenso e só permite consulta."
            )
        yield TenantContext(db, claims.user_id, membership)


# scope="function" confirma a transação antes de enviar a resposta. Se o COMMIT falhar,
# o cliente recebe erro, e não um sucesso falso.
_Context = Annotated[TenantContext, Depends(_tenant_context, scope="function")]


def require(
    *permissions: str, module: str | None = None
) -> Callable[[TenantContext], TenantContext]:
    """Exige ao menos uma das permissões e, se informado, o módulo em uso."""

    def dependency(context: _Context) -> TenantContext:
        if not context.membership.permissions.intersection(permissions):
            logger.warning(
                "permission_denied",
                extra={"tenant_id": str(context.tenant_id), "permission": permissions},
            )
            raise ApiError(403, "permission_denied", "Seu acesso não inclui esta área.")
        if module:
            entitlements.require_module(context.db, context.tenant_id, module)
        return context

    dependency.required_permissions = frozenset(permissions)  # type: ignore[attr-defined]
    dependency.required_module = module  # type: ignore[attr-defined]
    return dependency


def member() -> Callable[[TenantContext], TenantContext]:
    """Para rotas que só exigem vínculo ativo, como o contexto do painel."""

    def dependency(context: _Context) -> TenantContext:
        return context

    dependency.required_permissions = None  # type: ignore[attr-defined]
    return dependency


def platform_admin(claims: CurrentUser) -> AccessClaims:
    """Super Admin: precisa do cadastro ativo e de sessão aberta com segundo fator."""
    if not is_platform_session(claims):
        raise not_found()
    return claims


CurrentPlatformAdmin = Annotated[AccessClaims, Depends(platform_admin)]
