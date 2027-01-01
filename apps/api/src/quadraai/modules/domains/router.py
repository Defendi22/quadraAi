from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import PlainTextResponse

from quadraai.core import rate_limit
from quadraai.core.config import get_settings
from quadraai.modules.domains import service
from quadraai.modules.domains.schemas import (
    AddDomainInput,
    ArenaDomainOutput,
    ArenaDomainsOutput,
    DomainRecordOutput,
)
from quadraai.modules.identity.dependencies import TenantContext, require

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}/domains", tags=["domínios"])

# Só alcançável dentro da rede dos contêineres: o Nginx recusa /api/internal.
internal_router = APIRouter(prefix="/api/internal", include_in_schema=False)

# Ver, trocar o principal e remover continuam possíveis para quem perdeu o recurso.
DomainManager = Annotated[TenantContext, Depends(require("domains.manage"))]
OwnDomainManager = Annotated[
    TenantContext, Depends(require("domains.manage", module=service.MODULE))
]


def _output(ctx: TenantContext) -> ArenaDomainsOutput:
    found = service.overview(ctx.scope)
    return ArenaDomainsOutput(
        module_available=found.module.available,
        module_enabled=found.module.effective,
        items=[
            ArenaDomainOutput.model_validate(
                {
                    "id": item.row.id,
                    "hostname": item.row.hostname,
                    "root_hostname": item.root.hostname if item.root else None,
                    "url": get_settings().tenant_url(item.row.hostname),
                    "kind": item.row.kind,
                    "status": item.row.status,
                    "reason": item.row.last_error,
                    "is_primary": item.row.is_primary,
                    "can_be_primary": item.can_be_primary,
                    "checking": item.checking,
                    "last_checked_at": item.row.last_checked_at,
                    "deadline": item.deadline,
                    "records": [DomainRecordOutput.model_validate(r) for r in item.records],
                }
            )
            for item in found.items
        ],
    )


@router.get("")
def list_arena_domains(ctx: DomainManager) -> ArenaDomainsOutput:
    """Endereços da arena e o que falta no DNS de cada domínio próprio."""
    return _output(ctx)


@router.post("", status_code=201)
def add_domain(body: AddDomainInput, ctx: OwnDomainManager) -> ArenaDomainsOutput:
    """Cadastra um domínio próprio. O www e o domínio sem www entram juntos."""
    service.add(ctx.scope, body.hostname)
    return _output(ctx)


@router.post("/{domain_id}/verify")
def verify_domain(domain_id: UUID, ctx: OwnDomainManager) -> ArenaDomainsOutput:
    """Pede uma nova conferência do DNS. O resultado chega em segundos, na lista de endereços."""
    rate_limit.hit("domain_check", str(ctx.tenant_id), limit=30, window_seconds=600)
    service.request_check(ctx.scope, domain_id)
    return _output(ctx)


@router.post("/{domain_id}/make-primary")
def make_domain_primary(domain_id: UUID, ctx: DomainManager) -> ArenaDomainsOutput:
    """Define o endereço oficial. Os outros redirecionam para ele."""
    service.make_primary(ctx.scope, domain_id)
    return _output(ctx)


@router.delete("/{domain_id}")
def remove_domain(domain_id: UUID, ctx: DomainManager) -> ArenaDomainsOutput:
    """Remove um domínio próprio. Se era o principal, o endereço do QuadraAI assume."""
    service.remove(ctx.scope, domain_id)
    return _output(ctx)


@internal_router.get("/certificate-hostnames", response_class=PlainTextResponse)
def certificate_hostnames() -> str:
    """Um endereço por linha, para o script que emite e renova os certificados."""
    return "".join(f"{hostname}\n" for hostname in service.certificate_hostnames())
