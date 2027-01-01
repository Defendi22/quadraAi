"""O que a arena pode ligar e desligar (PLAN.md, seção 12.7). Regras puras, sem banco."""

from dataclasses import dataclass
from typing import Literal

Event = Literal[
    "requested", "confirmed", "rejected", "expired", "cancelled", "rescheduled", "reminder",
    "recurring_started", "recurring_ended", "recurring_skipped",
]  # fmt: skip
Recipient = Literal["customer", "staff"]
Key = Literal[
    "customer_requested", "customer_confirmed", "customer_declined", "customer_cancelled",
    "customer_rescheduled", "customer_reminder", "customer_recurring",
    "staff_requested", "staff_booked", "staff_cancelled", "staff_skipped",
]  # fmt: skip

REMINDER_HOURS = 24


@dataclass(frozen=True)
class Option:
    """Um e-mail que a arena controla, com o valor de fábrica."""

    key: Key
    enabled: bool = True
    # A confirmação é a prova da reserva, então não se desliga.
    locked: bool = False
    hours_before: int | None = None
    accepts_note: bool = False


OPTIONS: dict[Key, Option] = {
    option.key: option
    for option in (
        Option("customer_requested"),
        Option("customer_confirmed", locked=True, accepts_note=True),
        Option("customer_declined"),
        Option("customer_cancelled"),
        Option("customer_rescheduled"),
        Option("customer_reminder", hours_before=REMINDER_HOURS, accepts_note=True),
        Option("customer_recurring"),
        Option("staff_requested"),
        # Com o painel aberto, um e-mail a cada reserva seria excesso. Quem quiser liga.
        Option("staff_booked", enabled=False),
        Option("staff_cancelled"),
        Option("staff_skipped"),
    )
}

_KEYS: dict[Recipient, dict[Event, Key]] = {
    "customer": {
        "requested": "customer_requested",
        "confirmed": "customer_confirmed",
        "rejected": "customer_declined",
        "expired": "customer_declined",
        "cancelled": "customer_cancelled",
        "rescheduled": "customer_rescheduled",
        "reminder": "customer_reminder",
        "recurring_started": "customer_recurring",
        "recurring_ended": "customer_recurring",
    },
    "staff": {
        "requested": "staff_requested",
        "confirmed": "staff_booked",
        "cancelled": "staff_cancelled",
        "recurring_skipped": "staff_skipped",
    },
}

CUSTOMER_EVENTS = tuple(_KEYS["customer"])


def key_for(recipient: Recipient, event: Event) -> Key | None:
    """A opção que controla este e-mail. Nulo quando o acontecimento não gera e-mail."""
    return _KEYS[recipient].get(event)


def event_of(before: str | None, after: str, *, moved: bool) -> Event | None:
    """O acontecimento por trás de uma linha do histórico da reserva."""
    if moved:
        return "rescheduled"
    match after:
        case "pending_approval":
            return "requested"
        case "confirmed" | "rejected" | "expired" | "cancelled" if before != after:
            return after
        case _:
            return None


# A situação em que cada e-mail ainda diz a verdade. Se a reserva já mudou de novo, ele não sai.
STILL_TRUE: dict[Event, frozenset[str]] = {
    "requested": frozenset({"pending_approval"}),
    "confirmed": frozenset({"confirmed"}),
    "rejected": frozenset({"rejected"}),
    "expired": frozenset({"expired"}),
    "cancelled": frozenset({"cancelled"}),
    "rescheduled": frozenset({"pending_approval", "confirmed"}),
    "reminder": frozenset({"confirmed"}),
}
