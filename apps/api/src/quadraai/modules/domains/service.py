"""Domínios do tenant e resolução por hostname."""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core.config import get_settings
from quadraai.core.db import set_context, transaction
from quadraai.core.errors import ApiError
from quadraai.modules.domains.hostnames import normalize_hostname
from quadraai.modules.domains.models import TenantDomain
from quadraai.modules.platform.models import Tenant

# Situações em que o endereço responde. São as mesmas de resolve_tenant, no banco.
LIVE = ("active", "degraded")


def create_platform_domain(db: Session, tenant_id: UUID, slug: str) -> None:
    db.add(
        TenantDomain(
            tenant_id=tenant_id,
            hostname=f"{slug}.{get_settings().base_domain}",
            kind="platform",
            status="active",
            is_primary=True,
        )
    )
    db.flush()


def list_domains(db: Session, tenant_id: UUID) -> list[TenantDomain]:
    return list(
        db.scalars(
            select(TenantDomain)
            .where(TenantDomain.tenant_id == tenant_id)
            .order_by(TenantDomain.is_primary.desc(), TenantDomain.hostname)
        )
    )


def primary_url(db: Session, tenant_id: UUID) -> str | None:
    hostname = db.scalar(
        select(TenantDomain.hostname).where(
            TenantDomain.tenant_id == tenant_id,
            TenantDomain.is_primary,
            TenantDomain.status.in_(LIVE),
        )
    )
    return get_settings().tenant_url(hostname) if hostname else None


def _changed() -> ApiError:
    return ApiError(
        409, "invalid_transition", "A situação deste endereço mudou. Atualize a página."
    )


def _make_primary(db: Session, chosen: TenantDomain, others: list[TenantDomain]) -> None:
    for other in others:
        other.is_primary = False
    # O índice único aceita um principal por vez, então o antigo sai antes.
    db.flush()
    chosen.is_primary = True


def disable(db: Session, tenant_id: UUID, domain_id: UUID) -> str:
    """Tira o endereço do ar. Se era o principal, outro que esteja no ar assume."""
    rows = list_domains(db, tenant_id)
    domain = next(row for row in rows if row.id == domain_id)
    if domain.status == "disabled":
        raise _changed()
    domain.status = "disabled"
    live = [row for row in rows if row.status in LIVE]
    if domain.is_primary and live:
        # O endereço da plataforma não depende de DNS de terceiros.
        heir = next((row for row in live if row.kind == "platform"), live[0])
        _make_primary(db, heir, [domain])
    db.flush()
    return domain.hostname


def activate(db: Session, tenant_id: UUID, domain_id: UUID) -> str:
    """Devolve um endereço desativado. Domínio próprio nunca verificado volta para a verificação."""
    rows = list_domains(db, tenant_id)
    domain = next(row for row in rows if row.id == domain_id)
    if domain.status != "disabled":
        raise _changed()
    ready = domain.kind == "platform" or domain.verified_at is not None
    domain.status = "active" if ready else "pending_verification"
    try:
        db.flush()
    except IntegrityError as error:
        raise ApiError(409, "hostname_taken", "Outra arena já usa este endereço.") from error
    primary = next((row for row in rows if row.is_primary), None)
    if ready and (primary is None or primary.status not in LIVE):
        _make_primary(db, domain, [primary] if primary else [])
        db.flush()
    return domain.hostname


@dataclass(frozen=True)
class PublicSite:
    name: str
    slug: str
    is_published: bool
    canonical_url: str
    is_canonical_host: bool


def public_site(raw_host: str | None) -> PublicSite:
    """Carrega o site do hostname. Domínio desconhecido nunca cai em um tenant padrão."""
    hostname = normalize_hostname(raw_host or "")
    if hostname is None:
        raise _tenant_not_found()
    with transaction("api") as db:
        found = db.execute(
            text("SELECT * FROM resolve_tenant(:hostname)"), {"hostname": hostname}
        ).one_or_none()
        if found is None or found.status == "cancelled":
            raise _tenant_not_found()
        if found.status == "suspended":
            raise ApiError(403, "tenant_suspended", "Esta página está indisponível no momento.")
        set_context(db, tenant_id=found.tenant_id)
        tenant = db.scalars(select(Tenant).where(Tenant.id == found.tenant_id)).one()
        primary = found.primary_hostname or hostname
        return PublicSite(
            name=tenant.name,
            slug=tenant.slug,
            is_published=tenant.published_at is not None,
            canonical_url=get_settings().tenant_url(primary),
            is_canonical_host=primary == hostname,
        )


def _tenant_not_found() -> ApiError:
    return ApiError(404, "tenant_not_found", "Não há nenhuma página neste endereço.")
