"""Eventos gravados na mesma transação da operação de negócio (PLAN.md, seção 6.6)."""

from typing import Any
from uuid import UUID, uuid7

from sqlalchemy import JSON, bindparam, text
from sqlalchemy.orm import Session


def publish(
    db: Session, event_type: str, payload: dict[str, Any], *, tenant_id: UUID | None = None
) -> None:
    db.execute(
        text(
            "INSERT INTO outbox_events (id, tenant_id, type, payload)"
            " VALUES (:id, :tenant_id, :type, :payload)"
        ).bindparams(bindparam("payload", type_=JSON)),
        {"id": uuid7(), "tenant_id": tenant_id, "type": event_type, "payload": payload},
    )
