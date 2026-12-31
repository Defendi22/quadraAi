"""Modelos de função copiados para cada novo tenant (PLAN.md, seção 10.2)."""

from dataclasses import dataclass

ALL_PERMISSIONS = frozenset(
    {
        "schedule.read",
        "reservations.read",
        "reservations.write",
        "reservations.approve",
        "reservations.override_rules",
        "customers.read",
        "customers.write",
        "customers.export",
        "courts.manage",
        "catalog.manage",
        "finance.read",
        "payments.record",
        "payments.refund",
        "reports.read",
        "landing.manage",
        "domains.manage",
        "settings.manage",
        "modules.manage",
        "staff.manage",
        "billing.manage",
        "audit.read",
    }
)


@dataclass(frozen=True)
class RoleTemplate:
    key: str
    name: str
    permissions: frozenset[str]
    is_locked: bool = False


ROLE_TEMPLATES = (
    RoleTemplate("owner", "Proprietário", ALL_PERMISSIONS, is_locked=True),
    RoleTemplate("admin", "Administrador", ALL_PERMISSIONS - {"billing.manage"}),
    RoleTemplate(
        "reception",
        "Recepção",
        frozenset(
            {
                "schedule.read",
                "reservations.read",
                "reservations.write",
                "reservations.approve",
                "customers.read",
                "customers.write",
                "payments.record",
            }
        ),
    ),
    RoleTemplate(
        "finance",
        "Financeiro",
        frozenset(
            {
                "schedule.read",
                "reservations.read",
                "customers.read",
                "finance.read",
                "payments.record",
                "payments.refund",
                "reports.read",
            }
        ),
    ),
)
