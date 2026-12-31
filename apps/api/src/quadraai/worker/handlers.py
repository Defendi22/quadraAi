"""Ações por tipo de evento. A entrega é "pelo menos uma vez"."""

from collections.abc import Callable
from typing import Any

from quadraai.core.security import decrypt
from quadraai.modules.notifications import email


def _invitation(payload: dict[str, Any]) -> None:
    email.send_invitation(
        payload["to"], payload["tenant_name"], decrypt(payload["token_encrypted"])
    )


def _password_reset(payload: dict[str, Any]) -> None:
    email.send_password_reset(payload["to"], decrypt(payload["token_encrypted"]))


HANDLERS: dict[str, Callable[[dict[str, Any]], None]] = {
    "email.invitation": _invitation,
    "email.password_reset": _password_reset,
}
