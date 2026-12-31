"""Registro de auditoria. Só insere: a API não tem privilégio para alterar ou apagar."""

from collections.abc import Iterable, Iterator
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select, text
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


# Só nomes da própria arena: cada parte filtra o tenant, além da RLS.
_NAMES = text(
    """
    SELECT id::text AS key, name FROM courts WHERE tenant_id = :t AND id = ANY(:ids)
    UNION ALL
    SELECT id::text, name FROM tenant_modalities WHERE tenant_id = :t AND id = ANY(:ids)
    UNION ALL
    SELECT id::text, name FROM tenant_facilities WHERE tenant_id = :t AND id = ANY(:ids)
    UNION ALL
    SELECT id::text, name FROM tenant_services WHERE tenant_id = :t AND id = ANY(:ids)
    UNION ALL
    SELECT id::text, name FROM pricing_rules WHERE tenant_id = :t AND id = ANY(:ids)
    UNION ALL
    SELECT id::text, name FROM roles WHERE tenant_id = :t AND id = ANY(:ids)
    UNION ALL
    SELECT m.id::text, u.name FROM tenant_users m JOIN users u ON u.id = m.user_id
    WHERE m.tenant_id = :t AND m.id = ANY(:ids)
    UNION ALL
    SELECT u.id::text, u.name FROM tenant_users m JOIN users u ON u.id = m.user_id
    WHERE m.tenant_id = :t AND u.id = ANY(:ids)
    UNION ALL
    SELECT id::text, name FROM customers
    WHERE :customers AND tenant_id = :t AND id = ANY(:ids) AND anonymized_at IS NULL
    UNION ALL
    SELECT key, name FROM modules WHERE key = ANY(:modules)
    """
)


def _ids(value: object) -> Iterator[UUID]:
    if isinstance(value, dict):
        for item in value.values():
            yield from _ids(item)
    elif isinstance(value, list):
        for item in value:
            yield from _ids(item)
    elif isinstance(value, str) and len(value) == 36:
        try:
            yield UUID(value)
        except ValueError:
            return


def names(
    db: Session, tenant_id: UUID, items: Iterable[AuditLog], *, customers: bool
) -> dict[str, str]:
    """Nome atual do que o histórico cita por id. O que foi apagado fica de fora.

    customers: quem lê o histórico também pode ver os clientes.
    """
    ids: set[UUID] = set()
    modules: set[str] = set()
    for item in items:
        if item.actor_kind == "platform":
            continue
        ids.update(_ids(item.changes))
        ids.update(value for value in (item.actor_user_id, item.entity_id) if value)
        if item.entity_type == "module":
            modules.add(str(item.changes.get("module")))
    if not ids and not modules:
        return {}
    rows = db.execute(
        _NAMES,
        {"t": tenant_id, "ids": list(ids), "modules": list(modules), "customers": customers},
    )
    return {row.key: row.name for row in rows}
