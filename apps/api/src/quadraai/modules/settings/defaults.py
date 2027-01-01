"""Configuração com que toda arena nasce (PLAN.md, seção 9.1).

É criada pelo console, na mesma transação do tenant. Só define valores: cada módulo grava as
próprias tabelas.
"""

from uuid import UUID

from sqlalchemy.orm import Session

from quadraai.modules.finance import service as finance
from quadraai.modules.landing import service as landing
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.settings.models import TenantBranding, TenantSettings


def seed_configuration(db: Session, tenant_id: UUID) -> None:
    db.add(TenantSettings(tenant_id=tenant_id))
    db.add(
        TenantBranding(
            tenant_id=tenant_id,
            primary_color="#1f6f4a",
            secondary_color="#d9f26b",
            font_key="ibm-plex-sans",
            template_key="classic",
        )
    )
    landing.seed_sections(db, tenant_id)
    scheduling.seed_schedule(db, tenant_id)
    finance.seed_payments(db, tenant_id)
    db.flush()
