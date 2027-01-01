from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from quadraai.core.errors import not_found
from quadraai.modules.platform.models import Tenant


def lock_tenant(db: Session, tenant_id: UUID) -> Tenant:
    """Primeira trava de toda alteração do console em uma arena."""
    tenant = db.scalar(select(Tenant).where(Tenant.id == tenant_id).with_for_update())
    if tenant is None:
        raise not_found()
    return tenant
