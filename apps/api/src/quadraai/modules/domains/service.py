"""Domínios do tenant e resolução por hostname."""

import secrets
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core.config import get_settings
from quadraai.core.db import set_context, transaction
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.domains import guidance, lifecycle
from quadraai.modules.domains.hostnames import normalize_hostname, parse_own, root_of, www_of
from quadraai.modules.domains.models import TenantDomain
from quadraai.modules.platform.models import Tenant
from quadraai.modules.settings import entitlements
from quadraai.modules.settings.changes import lock_tenant, record

# Situações em que o endereço responde. São as mesmas de resolve_tenant, no banco.
LIVE = ("active", "degraded")
MODULE = "custom_domain"
MAX_OWN_DOMAINS = 3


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


def _canonical(db: Session, tenant_id: UUID) -> str | None:
    """O endereço para onde os outros redirecionam.

    Um domínio próprio com o DNS quebrado, ou cujo recurso saiu do plano, cede o lugar ao da
    plataforma. O redirecionamento nunca leva a um endereço que pode não abrir.
    """
    live = [row for row in list_domains(db, tenant_id) if row.status in LIVE]
    primary = next((row for row in live if row.is_primary), None)
    if primary is None or primary.kind == "platform":
        return primary.hostname if primary else None
    fallback = next((row for row in live if row.kind == "platform"), None)
    if fallback is None or (primary.status == "active" and _has_module(db, tenant_id)):
        return primary.hostname
    return fallback.hostname


def _has_module(db: Session, tenant_id: UUID) -> bool:
    return entitlements.module_states(db, tenant_id, with_pending=False)[MODULE].effective


def primary_url(db: Session, tenant_id: UUID) -> str | None:
    hostname = _canonical(db, tenant_id)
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


def set_status(
    db: Session, domain: TenantDomain, status: lifecycle.Status, reason: str | None = None
) -> None:
    if domain.status != status:
        # O relógio é o do banco, igual para todos os processos.
        domain.status_since = db.scalars(select(func.now())).one()
    domain.status = status
    domain.last_error = reason


def _hand_over(db: Session, leaving: TenantDomain, rows: list[TenantDomain]) -> None:
    """Passa o posto de principal para outro endereço no ar, se houver."""
    live = [row for row in rows if row.status in LIVE and row is not leaving]
    if leaving.is_primary and live:
        # O endereço da plataforma não depende de DNS de terceiros.
        heir = next((row for row in live if row.kind == "platform"), live[0])
        _make_primary(db, heir, [leaving])


def disable(
    db: Session, tenant_id: UUID, domain_id: UUID, reason: lifecycle.Reason = "blocked"
) -> str:
    """Tira o endereço do ar. Se era o principal, outro que esteja no ar assume."""
    rows = list_domains(db, tenant_id)
    domain = next(row for row in rows if row.id == domain_id)
    if domain.status == "disabled":
        raise _changed()
    set_status(db, domain, "disabled", reason)
    domain.next_check_at = None
    _hand_over(db, domain, rows)
    db.flush()
    return domain.hostname


def activate(db: Session, tenant_id: UUID, domain_id: UUID) -> str:
    """Devolve um endereço desativado. Domínio próprio nunca verificado volta para a verificação."""
    rows = list_domains(db, tenant_id)
    domain = next(row for row in rows if row.id == domain_id)
    if domain.status != "disabled":
        raise _changed()
    ready = domain.kind == "platform" or domain.verified_at is not None
    if ready:
        set_status(db, domain, "active")
    else:
        _start_over(db, domain, _new_token())
    if domain.kind == "custom":
        domain.next_check_at = domain.status_since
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
class Address:
    """O endereço acessado e a arena dele."""

    hostname: str
    tenant: Tenant
    canonical_url: str
    is_canonical: bool


def open_address(db: Session, raw_host: str | None) -> Address:
    """Descobre a arena do hostname e prende a transação a ela.

    Domínio desconhecido nunca cai em um tenant padrão.
    """
    hostname = normalize_hostname(raw_host or "")
    if hostname is None:
        raise _tenant_not_found()
    found = db.execute(
        text("SELECT * FROM resolve_tenant(:hostname)"), {"hostname": hostname}
    ).one_or_none()
    if found is None or found.status == "cancelled":
        raise _tenant_not_found()
    if found.status == "suspended":
        raise ApiError(403, "tenant_suspended", "Esta página está indisponível no momento.")
    set_context(db, tenant_id=found.tenant_id)
    primary = _canonical(db, found.tenant_id) or hostname
    return Address(
        hostname=hostname,
        tenant=db.scalars(select(Tenant).where(Tenant.id == found.tenant_id)).one(),
        canonical_url=get_settings().tenant_url(primary),
        is_canonical=primary == hostname,
    )


def _tenant_not_found() -> ApiError:
    return ApiError(404, "tenant_not_found", "Não há nenhuma página neste endereço.")


# Domínio próprio, no painel da arena ------------------------------------------------------


@dataclass(frozen=True)
class DomainView:
    """Um endereço da arena, com o que falta fazer no DNS."""

    row: TenantDomain
    # O domínio sem www, que só redireciona. Vem junto com o www.
    root: TenantDomain | None
    records: list[guidance.Record]
    checking: bool
    can_be_primary: bool
    deadline: datetime | None


@dataclass(frozen=True)
class Overview:
    module: entitlements.ModuleState
    items: list[DomainView]


def _root_row(main: TenantDomain, rows: list[TenantDomain]) -> TenantDomain | None:
    return next((row for row in rows if www_of(row.hostname) == main.hostname), None)


def _group(domain: TenantDomain, rows: list[TenantDomain]) -> list[TenantDomain]:
    root = _root_row(domain, rows)
    return [domain, root] if root else [domain]


def _view(row: TenantDomain, rows: list[TenantDomain]) -> DomainView:
    root = _root_row(row, rows)
    return DomainView(
        row=row,
        root=root,
        records=guidance.records(row, root) if row.kind == "custom" else [],
        checking=row.check_requested_at is not None
        and (row.last_checked_at is None or row.last_checked_at < row.check_requested_at),
        can_be_primary=not row.is_primary and row.status == "active",
        deadline=lifecycle.deadline(row.status, row.status_since)  # type: ignore[arg-type]
        if row.kind == "custom"
        else None,
    )


def overview(scope: Scope) -> Overview:
    rows = list_domains(scope.db, scope.tenant_id)
    with_www = {row.hostname for row in rows}
    return Overview(
        module=entitlements.module_states(scope.db, scope.tenant_id, with_pending=False)[MODULE],
        items=[_view(row, rows) for row in rows if www_of(row.hostname) not in with_www],
    )


def _new_token() -> str:
    return secrets.token_hex(16)


def _start_over(db: Session, domain: TenantDomain, token: str) -> None:
    """Volta à verificação. Uma comprovação antiga não vale para sempre."""
    set_status(db, domain, "pending_verification")
    domain.verification_token = token
    domain.verified_at = None
    domain.pointing_error = domain.found_address = domain.last_checked_at = None


def _own(scope: Scope, domain_id: UUID) -> tuple[TenantDomain, list[TenantDomain]]:
    lock_tenant(scope)
    rows = list_domains(scope.db, scope.tenant_id)
    domain = next((row for row in rows if row.id == domain_id), None)
    if domain is None:
        raise not_found()
    return domain, rows


def _require_custom(domain: TenantDomain) -> None:
    if domain.kind != "custom":
        raise ApiError(409, "platform_domain", "O endereço do QuadraAI é fixo.")
    if _is_blocked(domain):
        raise ApiError(
            409, "domain_blocked", "O QuadraAI tirou este domínio do ar. Fale com o suporte."
        )


def _is_blocked(domain: TenantDomain) -> bool:
    return domain.status == "disabled" and domain.last_error == "blocked"


def add(scope: Scope, value: str) -> None:
    """Cadastra o domínio. Ele só responde depois que o DNS comprovar de quem é."""
    lock_tenant(scope)
    try:
        hostname = parse_own(value, get_settings().base_domain)
    except ValueError as error:
        raise invalid(hostname=str(error)) from error
    rows = list_domains(scope.db, scope.tenant_id)
    known = {row.hostname for row in rows}
    if hostname in known:
        raise invalid(hostname="Este domínio já está na lista.")
    # O domínio sem www acompanha o outro e não conta.
    own = [row for row in rows if row.kind == "custom" and www_of(row.hostname) not in known]
    if len(own) >= MAX_OWN_DOMAINS:
        raise invalid(hostname=f"Cada arena pode ter até {MAX_OWN_DOMAINS} domínios próprios.")
    root = root_of(hostname)
    names = [hostname, root] if root and hostname == www_of(root) else [hostname]
    token = _new_token()
    now = scope.db.scalars(select(func.now())).one()
    main, *_ = created = [
        TenantDomain(
            tenant_id=scope.tenant_id, hostname=name, kind="custom", next_check_at=now,
            status="pending_verification", verification_token=token,
        )
        for name in names if name not in known
    ]  # fmt: skip
    scope.db.add_all(created)
    scope.db.flush()
    record(scope, "domain.added", "domain", main.id, {"hostname": [None, hostname]})


def request_check(scope: Scope, domain_id: UUID) -> None:
    """Pede uma nova conferência ao worker. Um domínio que parou volta para a verificação."""
    domain, rows = _own(scope, domain_id)
    _require_custom(domain)
    stopped = domain.status in ("failed", "disabled")
    # Quem só perdeu o prazo segue com os registros que já criou.
    token = domain.verification_token if domain.status != "disabled" else None
    token = token or _new_token()
    now = scope.db.scalars(select(func.now())).one()
    for row in _group(domain, rows):
        if _is_blocked(row):
            continue
        if row.status in ("failed", "disabled"):
            _start_over(scope.db, row, token)
        # O mesmo registro TXT comprova o domínio com e sem www.
        row.verification_token = token
        row.check_requested_at = row.next_check_at = now
    scope.db.flush()
    if stopped:
        record(scope, "domain.retried", "domain", domain.id, {"hostname": [None, domain.hostname]})


def make_primary(scope: Scope, domain_id: UUID) -> None:
    """Escolhe o endereço oficial. Os outros passam a redirecionar para ele."""
    domain, rows = _own(scope, domain_id)
    if domain.is_primary:
        return
    if domain.status != "active" or www_of(domain.hostname) in {row.hostname for row in rows}:
        raise ApiError(409, "domain_not_ready", "Este endereço ainda não pode ser o principal.")
    if domain.kind == "custom":
        entitlements.require_module(scope.db, scope.tenant_id, MODULE)
    before = [row for row in rows if row.is_primary]
    _make_primary(scope.db, domain, before)
    names = [before[0].hostname if before else None, domain.hostname]
    record(scope, "domain.primary_changed", "domain", domain.id, {"hostname": names})


def remove(scope: Scope, domain_id: UUID) -> None:
    """Apaga o domínio próprio. Cadastrar de novo exige outra comprovação."""
    domain, rows = _own(scope, domain_id)
    leaving = _group(domain, rows)
    for row in leaving:
        _require_custom(row)
    _hand_over(scope.db, domain, [row for row in rows if row not in leaving[1:]])
    for row in leaving:
        scope.db.delete(row)
    scope.db.flush()
    record(scope, "domain.removed", "domain", domain.id, {"hostname": [domain.hostname, None]})


def certificate_hostnames() -> list[str]:
    """Endereços que podem receber certificado: comprovados e já apontados para cá."""
    with transaction("platform") as db:
        return list(
            db.scalars(
                select(TenantDomain.hostname)
                .join(Tenant, Tenant.id == TenantDomain.tenant_id)
                .where(
                    TenantDomain.kind == "custom",
                    TenantDomain.status.in_(("provisioning", *LIVE)),
                    Tenant.status != "cancelled",
                )
                .distinct()
                .order_by(TenantDomain.hostname)
            )
        )
