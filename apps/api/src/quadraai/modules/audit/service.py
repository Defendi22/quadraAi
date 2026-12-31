"""Registro de auditoria. Só insere: a API não tem privilégio para alterar ou apagar."""

from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from quadraai.core.logging import request_id_var
from quadraai.modules.audit.models import AuditLog

ActorKind = Literal["staff", "platform", "customer", "system"]


def record(
    db: Session,
    action: str,
    entity_type: str,
    *,
    actor_kind: ActorKind,
    tenant_id: UUID | None = None,
    actor_user_id: UUID | None = None,
    entity_id: UUID | None = None,
    changes: dict[str, Any] | None = None,
    ip: str | None = None,
) -> None:
    db.add(
        AuditLog(
            tenant_id=tenant_id,
            actor_kind=actor_kind,
            actor_user_id=actor_user_id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            changes=changes or {},
            ip=ip,
            request_id=request_id_var.get(),
        )
    )


def list_for_tenant(
    db: Session, tenant_id: UUID, *, before: UUID | None, limit: int
) -> list[AuditLog]:
    # O UUIDv7 é ordenado no tempo, então serve de cursor.
    query = select(AuditLog).where(AuditLog.tenant_id == tenant_id)
    if before:
        query = query.where(AuditLog.id < before)
    return list(db.scalars(query.order_by(AuditLog.id.desc()).limit(limit)))
