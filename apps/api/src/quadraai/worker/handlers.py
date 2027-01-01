"""Ações por tipo de evento. A entrega é "pelo menos uma vez"."""

from collections.abc import Callable
from typing import Any
from uuid import UUID

from quadraai.core.security import decrypt
from quadraai.modules.catalog import media
from quadraai.modules.notifications import email

# O tenant vem da linha do evento, e nunca do conteúdo.
type Handler = Callable[[UUID | None, dict[str, Any]], None]


def _invitation(_: UUID | None, payload: dict[str, Any]) -> None:
    email.send_invitation(
        payload["to"], payload["tenant_name"], decrypt(payload["token_encrypted"])
    )


def _password_reset(_: UUID | None, payload: dict[str, Any]) -> None:
    email.send_password_reset(payload["to"], decrypt(payload["token_encrypted"]))


def _for_media(action: Callable[[UUID, UUID], None]) -> Handler:
    def handler(tenant_id: UUID | None, payload: dict[str, Any]) -> None:
        if tenant_id is None:
            raise ValueError("evento de mídia sem tenant")
        action(tenant_id, UUID(payload["media_id"]))

    return handler


def _media_delete(_: UUID | None, payload: dict[str, Any]) -> None:
    media.delete_files(payload["upload_key"], payload["keys"])


HANDLERS: dict[str, Handler] = {
    "email.invitation": _invitation,
    "email.password_reset": _password_reset,
    "media.process": _for_media(media.process_upload),
    "media.expire": _for_media(media.expire_upload),
    "media.delete": _media_delete,
}
