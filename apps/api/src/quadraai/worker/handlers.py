"""Ações por tipo de evento. A entrega é "pelo menos uma vez"."""

from collections.abc import Callable
from typing import Any
from uuid import UUID

from quadraai.core.security import decrypt
from quadraai.modules.catalog import media
from quadraai.modules.notifications import email
from quadraai.modules.notifications import service as notifications
from quadraai.modules.notifications.options import Event

# O tenant vem da linha do evento, e nunca do conteúdo.
type Handler = Callable[[UUID | None, dict[str, Any]], None]


def _invitation(_: UUID | None, payload: dict[str, Any]) -> None:
    email.send_invitation(
        payload["to"], payload["tenant_name"], decrypt(payload["token_encrypted"])
    )


def _password_reset(_: UUID | None, payload: dict[str, Any]) -> None:
    email.send_password_reset(payload["to"], decrypt(payload["token_encrypted"]))


def _owner_invited(_: UUID | None, payload: dict[str, Any]) -> None:
    email.send_owner_invited(payload["to"], payload["tenant_name"], payload["invited"])


def _totp_failures(_: UUID | None, payload: dict[str, Any]) -> None:
    email.send_totp_failures(payload["to"])


def _tenant(tenant_id: UUID | None) -> UUID:
    if tenant_id is None:
        raise ValueError("evento sem tenant")
    return tenant_id


def _for_media(action: Callable[[UUID, UUID], None]) -> Handler:
    def handler(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
        action(_tenant(tenant_id), UUID(payload["media_id"]))

    return handler


def _reservation_changed(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
    notifications.on_reservation_changed(_tenant(tenant_id), UUID(payload["change_id"]))


_RECURRING: dict[str, Event] = {
    "started": "recurring_started", "ended": "recurring_ended", "skipped": "recurring_skipped",
}  # fmt: skip


def _recurring_changed(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
    notifications.on_recurring_changed(
        _tenant(tenant_id), UUID(payload["recurring_id"]), _RECURRING[payload["event"]],
        payload["change_id"],
    )  # fmt: skip


def _notification_email(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
    notifications.deliver(_tenant(tenant_id), UUID(payload["notification_id"]))


def _media_delete(_: UUID | None, payload: dict[str, Any]) -> None:
    media.delete_files(payload["upload_key"], payload["keys"])


def _email_abandoned(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
    notifications.give_up(_tenant(tenant_id), UUID(payload["notification_id"]))


# O que fazer quando as tentativas acabam.
GIVE_UP: dict[str, Handler] = {"notification.email": _email_abandoned}

HANDLERS: dict[str, Handler] = {
    "email.invitation": _invitation,
    "email.password_reset": _password_reset,
    "email.owner_invited": _owner_invited,
    "email.totp_failures": _totp_failures,
    "media.process": _for_media(media.process_upload),
    "media.expire": _for_media(media.expire_upload),
    "media.delete": _media_delete,
    "reservation.changed": _reservation_changed,
    "recurring.changed": _recurring_changed,
    "notification.email": _notification_email,
}
