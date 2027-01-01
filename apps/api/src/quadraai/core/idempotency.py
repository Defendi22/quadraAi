"""Repetição segura de criações (PLAN.md, seção 15.1).

A chave é gravada na transação que cria o recurso: se a criação falha, a chave some junto e a
pessoa pode tentar de novo.
"""

import hashlib
import json
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from quadraai.core.errors import ApiError


def claim(
    db: Session, tenant_id: UUID, scope: str, key: str, request: Any, resource_id: UUID
) -> UUID:
    """Reserva a chave para resource_id, ou devolve o id do que ela já criou.

    Duas requisições ao mesmo tempo: a segunda espera a primeira confirmar e recebe o mesmo id.
    """
    digest = hashlib.sha256(json.dumps(request, sort_keys=True, default=str).encode()).hexdigest()
    values = {
        "t": tenant_id, "scope": scope, "key": key, "hash": digest, "resource": resource_id,
    }  # fmt: skip
    created = db.execute(
        text(
            "INSERT INTO idempotency_keys"
            " (tenant_id, scope, key, request_hash, resource_id, expires_at)"
            " VALUES (:t, :scope, :key, :hash, :resource, now() + interval '24 hours')"
            " ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING resource_id"
        ),
        values,
    ).scalar()
    if created:
        return resource_id
    found = db.execute(
        text(
            "SELECT request_hash, resource_id FROM idempotency_keys"
            " WHERE tenant_id = :t AND scope = :scope AND key = :key"
        ),
        values,
    ).one()
    if found.request_hash != digest:
        raise ApiError(
            409, "idempotency_key_reused", "Esta operação já foi feita com outros dados."
        )
    existing: UUID = found.resource_id
    return existing
