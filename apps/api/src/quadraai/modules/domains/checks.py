"""Conferência dos domínios próprios, feita pelo worker (PLAN.md, seções 8.2 e 8.3).

Cada conferência lê o que precisa, consulta a rede fora de qualquer transação e só então grava.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlsplit
from uuid import UUID

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core.config import get_settings
from quadraai.core.db import transaction
from quadraai.core.logging import logger
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.domains import lifecycle, lookup, service
from quadraai.modules.domains.guidance import proof_host, proof_value
from quadraai.modules.domains.hostnames import root_of
from quadraai.modules.domains.models import TenantDomain
from quadraai.modules.platform.models import Tenant
from quadraai.modules.settings.changes import lock_tenant

BATCH = 10


def check_due() -> int:
    """Confere os endereços cuja hora chegou. Vários processos podem rodar ao mesmo tempo."""
    with transaction("worker") as db:
        rows = db.execute(text("SELECT * FROM claim_domain_checks(:n)"), {"n": BATCH}).all()
    for tenant_id, domain_id in rows:
        try:
            check(tenant_id, domain_id)
        except Exception as error:
            # Volta à fila sozinho quando a reserva de 10 minutos vence.
            logger.error(
                "domain_check_failed",
                extra={"tenant_id": tenant_id, "domain_id": domain_id},
                exc_info=error,
            )
    return len(rows)


@dataclass(frozen=True)
class _Question:
    """O endereço como estava quando a conferência começou."""

    hostname: str
    status: str
    token: str
    started_at: datetime


@dataclass(frozen=True)
class _Finding:
    answer: lifecycle.Answer
    found_address: str | None
    certificate: lookup.Certificate | None
    # Todos os comprovantes que estão no DNS agora.
    proofs: frozenset[str]


def _load(db: Session, tenant_id: UUID, domain_id: UUID) -> TenantDomain | None:
    return db.scalar(
        select(TenantDomain).where(
            TenantDomain.tenant_id == tenant_id, TenantDomain.id == domain_id
        )
    )


def check(tenant_id: UUID, domain_id: UUID) -> None:
    with transaction("worker", tenant_id=tenant_id) as db:
        row = _load(db, tenant_id, domain_id)
        if row is None or row.status in ("failed", "disabled"):
            return
        question = _Question(
            hostname=row.hostname,
            status=row.status,
            token=row.verification_token or "",
            started_at=db.scalars(select(func.now())).one(),
        )
    try:
        finding = _ask(question)
    except lookup.DnsUnavailable:
        # Sem resposta não há conclusão: nada muda, e os prazos não vencem por isso.
        logger.warning("domain_dns_unavailable", extra={"tenant_id": tenant_id})
        _finish(tenant_id, domain_id, question, None)
        return
    if question.status == "pending_verification" and finding.answer.proof_error is None:
        finding = _settle_ownership(tenant_id, question, finding)
    _finish(tenant_id, domain_id, question, finding)


def _ask(question: _Question) -> _Finding:
    hostname = question.hostname
    proofs: set[str] = set()
    proof_error: lifecycle.Reason | None = None
    if question.status == "pending_verification":
        proofs = lookup.texts(proof_host(hostname))
        if proof_value(question.token) not in proofs:
            proof_error = "txt_wrong" if proofs else "txt_missing"
    pointing_error, found = _pointing(hostname)
    if pointing_error is None and not lookup.may_issue(hostname, root_of(hostname) or hostname):
        pointing_error = "caa"
    # Só há o que procurar na borda depois que a emissão pode ter começado.
    certificate = None if proof_error else lookup.served_certificate(hostname)
    answer = lifecycle.Answer(proof_error, pointing_error, certificate is not None)
    return _Finding(answer, found, certificate, frozenset(proofs))


def _pointing(hostname: str) -> tuple[lifecycle.Pointing | None, str | None]:
    ours = get_settings().custom_domain_ip
    v4, v6 = lookup.addresses(hostname)
    if others := v4 - {ours}:
        return "elsewhere", min(others)
    if v6:
        # A borda não atende IPv6, e a autoridade certificadora prefere esse caminho.
        return "ipv6", min(v6)
    return (None, None) if v4 else ("not_found", None)


def _settle_ownership(tenant_id: UUID, question: _Question, finding: _Finding) -> _Finding:
    """Quem comprova por último fica com o domínio, se o dono anterior já não comprova."""
    with transaction("worker") as db:
        holders = db.execute(
            text("SELECT * FROM find_domain_holder(:hostname, :tenant)"),
            {"hostname": question.hostname, "tenant": tenant_id},
        ).all()
    for holder in holders:
        token = holder.verification_token
        if token and proof_value(token) in finding.proofs:
            answer = lifecycle.Answer("in_use", finding.answer.pointing_error, False)
            return _Finding(answer, finding.found_address, None, finding.proofs)
        with transaction("worker", tenant_id=holder.tenant_id) as db:
            lock_tenant(Scope(db, holder.tenant_id, None))
            row = _load(db, holder.tenant_id, holder.domain_id)
            if row and row.status in service.LIVE:
                before = row.status
                service.disable(db, holder.tenant_id, row.id, "transferred")
                _log(db, row, before)
    return finding


def _finish(
    tenant_id: UUID, domain_id: UUID, question: _Question, finding: _Finding | None
) -> None:
    with transaction("worker", tenant_id=tenant_id) as db:
        lock_tenant(Scope(db, tenant_id, None))
        row = _load(db, tenant_id, domain_id)
        if row is None:
            return
        now = db.scalars(select(func.now())).one()
        if (row.status, row.verification_token or "") != (question.status, question.token):
            # A arena ou a plataforma mexeu enquanto a rede respondia. Vale uma nova conferência.
            if row.status not in ("failed", "disabled"):
                row.next_check_at = now
            return
        row.last_checked_at = question.started_at
        if finding:
            _apply(db, row, finding, now)
        starts, ends = row.certificate_starts_at, row.certificate_expires_at
        ok = bool(starts and ends and not lifecycle.is_expiring(starts, ends, now))
        wait = lifecycle.next_check(row.status, now - row.status_since, certificate_ok=ok)  # type: ignore[arg-type]
        row.next_check_at = now + wait if wait else None
        if row.check_requested_at and row.check_requested_at > question.started_at:
            row.next_check_at = now


def _apply(db: Session, row: TenantDomain, finding: _Finding, now: datetime) -> None:
    before = row.status
    row.pointing_error = finding.answer.pointing_error
    row.found_address = finding.found_address
    row.certificate_starts_at = finding.certificate.starts_at if finding.certificate else None
    row.certificate_expires_at = finding.certificate.ends_at if finding.certificate else None
    step = lifecycle.advance(row.status, now - row.status_since, finding.answer)  # type: ignore[arg-type]
    if before == "pending_verification" and step.status != before and step.status != "failed":
        row.verified_at = now
    if step.status == "disabled":
        service.disable(db, row.tenant_id, row.id, step.reason or "not_pointing")
    else:
        try:
            with db.begin_nested():
                service.set_status(db, row, step.status, step.reason)
        except IntegrityError:
            # Outra arena ativou o mesmo endereço neste instante.
            service.set_status(db, row, "provisioning", "in_use")
    if row.status != before:
        _log(db, row, before)
    if finding.certificate and lifecycle.is_expiring(
        finding.certificate.starts_at, finding.certificate.ends_at, now
    ):
        _warn_expiring(row.hostname, finding.certificate)


def _log(db: Session, row: TenantDomain, before: str) -> None:
    """Histórico da arena, e a página pública guardada deixa de valer."""
    audit.record(
        db, f"domain.{row.status}", "domain", actor_kind="system", tenant_id=row.tenant_id,
        entity_id=row.id,
        changes={"hostname": [None, row.hostname], "status": [before, row.status]},
    )  # fmt: skip
    db.execute(
        update(Tenant)
        .where(Tenant.id == row.tenant_id)
        .values(config_version=Tenant.config_version + 1)
        .execution_options(synchronize_session=False)
    )


def _warn_expiring(hostname: str, certificate: lookup.Certificate) -> None:
    logger.error(
        "certificate_expiring",
        extra={"hostname": hostname, "expires_at": certificate.ends_at.isoformat()},
    )


@dataclass(frozen=True)
class PlatformCertificate:
    ends_at: datetime | None
    # Não vale mais ou já deveria ter sido renovado.
    at_risk: bool


def check_platform_certificate() -> PlatformCertificate | None:
    """O curinga cobre o painel e todas as arenas, então a falta dele é o pior caso.

    Nulo quando o ambiente não usa HTTPS.
    """
    url = urlsplit(get_settings().dashboard_url)
    if url.scheme != "https" or not url.hostname:
        return None
    certificate = lookup.served_certificate(url.hostname)
    if certificate is None:
        logger.error("certificate_missing", extra={"hostname": url.hostname})
        return PlatformCertificate(None, True)
    at_risk = lifecycle.is_expiring(certificate.starts_at, certificate.ends_at, datetime.now(UTC))
    if at_risk:
        _warn_expiring(url.hostname, certificate)
    return PlatformCertificate(certificate.ends_at, at_risk)
