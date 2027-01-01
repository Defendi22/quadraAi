"""Ciclo de vida do domínio próprio (PLAN.md, seção 8.2). Regras puras, sem banco nem rede."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

Status = Literal[
    "pending_verification", "verified", "provisioning", "active", "degraded", "failed", "disabled"
]
# Por que o endereço ainda não anda, ou por que parou.
Reason = Literal[
    "txt_missing",
    "txt_wrong",
    # Outra arena também comprova este domínio.
    "in_use",
    "certificate_missing",
    "not_pointing",
    # Outra arena comprovou ser a dona atual do domínio.
    "transferred",
    # Tirado do ar pela plataforma. Só ela devolve.
    "blocked",
]
Pointing = Literal["not_found", "elsewhere", "ipv6", "caa"]

VERIFY_WITHIN = timedelta(days=7)
CERTIFICATE_WITHIN = timedelta(days=3)
REPAIR_WITHIN = timedelta(days=14)


@dataclass(frozen=True)
class Answer:
    """O que o DNS e a borda responderam em uma conferência."""

    # Nulo quando o TXT confere.
    proof_error: Reason | None
    # Nulo quando o DNS traz as pessoas até aqui.
    pointing_error: Pointing | None
    has_certificate: bool


@dataclass(frozen=True)
class Step:
    status: Status
    reason: Reason | None = None


def advance(status: Status, elapsed: timedelta, answer: Answer) -> Step:
    """A situação seguinte. elapsed é o tempo desde que a atual começou."""
    if status in ("failed", "disabled"):
        return Step(status)
    if status in ("active", "degraded"):
        # Sem poder emitir de novo o endereço ainda responde, então a CAA não o derruba.
        if answer.pointing_error in (None, "caa"):
            return Step("active")
        if status == "degraded" and elapsed >= REPAIR_WITHIN:
            return Step("disabled", "not_pointing")
        return Step("degraded")
    if status == "pending_verification" and answer.proof_error:
        late = elapsed >= VERIFY_WITHIN
        return Step("failed" if late else "pending_verification", answer.proof_error)
    if answer.pointing_error:
        return Step("verified")
    if answer.has_certificate:
        return Step("active")
    if status == "provisioning" and elapsed >= CERTIFICATE_WITHIN:
        return Step("failed", "certificate_missing")
    return Step("provisioning")


def next_check(
    status: Status, elapsed: timedelta, *, certificate_ok: bool = True
) -> timedelta | None:
    """Mais vezes enquanto alguém espera, e uma vez por dia depois."""
    match status:
        case "pending_verification" | "verified":
            return timedelta(minutes=10) if elapsed < timedelta(days=1) else timedelta(hours=1)
        case "provisioning":
            return timedelta(minutes=1)
        case "active":
            # Há um alerta aberto. Ele precisa sair logo que a renovação acontecer.
            return timedelta(days=1) if certificate_ok else timedelta(minutes=15)
        case "degraded":
            return timedelta(hours=1)
        case _:
            return None


def deadline(status: Status, since: datetime) -> datetime | None:
    """Até quando a arena precisa agir."""
    if status == "pending_verification":
        return since + VERIFY_WITHIN
    if status == "degraded":
        return since + REPAIR_WITHIN
    return None


def is_expiring(starts_at: datetime, ends_at: datetime, now: datetime) -> bool:
    """Falta menos de 1/4 da validade: a renovação automática já deveria ter acontecido."""
    return ends_at - now < (ends_at - starts_at) / 4
