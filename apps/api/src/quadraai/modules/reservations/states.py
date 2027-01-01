"""Situações da reserva e o que pode vir depois de cada uma (PLAN.md, seção 11.2)."""

from datetime import datetime
from typing import Literal

Status = Literal[
    "pending_approval", "awaiting_payment", "confirmed", "completed", "no_show",
    "rejected", "expired", "cancelled",
]  # fmt: skip
Source = Literal["online", "staff", "recurring"]
Actor = Literal["customer", "staff", "system"]
Action = Literal["approve", "reject", "cancel", "reschedule", "no_show", "attended"]

TRANSITIONS: dict[Status, frozenset[Status]] = {
    "pending_approval": frozenset(
        {"confirmed", "awaiting_payment", "rejected", "expired", "cancelled"}
    ),
    "awaiting_payment": frozenset({"confirmed", "expired", "cancelled"}),
    "confirmed": frozenset({"cancelled", "completed", "no_show"}),
    # As duas correções existem porque a equipe pode tocar no botão errado.
    "completed": frozenset({"no_show"}),
    "no_show": frozenset({"completed"}),
    "rejected": frozenset(),
    "expired": frozenset(),
    "cancelled": frozenset(),
}
# Esperam uma resposta e têm prazo.
PENDING: frozenset[Status] = frozenset({"pending_approval", "awaiting_payment"})
# Seguram a quadra.
OCCUPYING: frozenset[Status] = PENDING | {"confirmed", "completed", "no_show"}


def can_change(before: Status, after: Status) -> bool:
    return after in TRANSITIONS[before]


def customer_can_cancel(
    status: Status, starts_at: datetime, cancel_until: datetime, now: datetime
) -> bool:
    """Pelo link. Desistir de um pedido sem resposta não tem prazo, só o início do jogo."""
    if status in PENDING:
        return now < starts_at
    return status == "confirmed" and now < min(cancel_until, starts_at)


def actions(status: Status, starts_at: datetime, now: datetime) -> list[Action]:
    """O que a equipe pode fazer agora, para o painel não repetir estas regras."""
    started = starts_at <= now
    match status:
        case "pending_approval":
            return ["approve", "reject", "reschedule", "cancel"]
        case "awaiting_payment":
            return ["reschedule", "cancel"]
        case "confirmed" if started:
            return ["attended", "no_show", "cancel"]
        case "confirmed":
            return ["reschedule", "cancel"]
        case "completed":
            return ["no_show"]
        case "no_show":
            return ["attended"]
        case _:
            return []
