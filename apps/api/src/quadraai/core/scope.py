"""Quem está agindo, em qual tenant e em qual transação."""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.orm import Session


@dataclass(frozen=True)
class Scope:
    db: Session
    tenant_id: UUID
    # Nulo na página pública, que só lê.
    actor_id: UUID | None
