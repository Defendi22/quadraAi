"""Eventos gravados na mesma transação da operação de negócio (PLAN.md, seção 6.6)."""

from typing import Any
from uuid import UUID, uuid7

from sqlalchemy import JSON, bindparam, text
from sqlalchemy.orm import Session


def publish(
    db: Session,
    event_type: str,
    payload: dict[str, Any],
    *,
    tenant_id: UUID | None = None,
    delay_seconds: int = 0,
) -> None:
    db.execute(
        text(
            "INSERT INTO outbox_events (id, tenant_id, type, payload, available_at)"
            " VALUES (:id, :tenant_id, :type, :payload, now() + make_interval(secs => :delay))"
        ).bindparams(bindparam("payload", type_=JSON)),
        {
            "id": uuid7(),
            "tenant_id": tenant_id,
            "type": event_type,
            "payload": payload,
            "delay": delay_seconds,
        },
    )
