"""Console completo: planos editáveis, contrato manual e uso dos limites (PLAN.md, seção 15.5)."""

from alembic import op

from quadraai.core.rls import TENANT

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

# Tudo de subscriptions que a arena pode ler. A observação interna fica de fora.
VISIBLE = (
    "id, tenant_id, plan_id, status, contracted_price_cents, current_period_start,"
    " current_period_end, trial_ends_on, cancelled_at, version, created_at, updated_at"
)

STATEMENTS = [
    "ALTER TABLE plans ADD COLUMN version integer NOT NULL DEFAULT 1",
    "CREATE UNIQUE INDEX plans_name ON plans (lower(name))",
    # O fim do teste é um dia do calendário da arena, como o vencimento.
    "ALTER TABLE subscriptions RENAME COLUMN trial_ends_at TO trial_ends_on",
    """
    ALTER TABLE subscriptions
      ALTER COLUMN trial_ends_on TYPE date
        USING (trial_ends_on AT TIME ZONE 'America/Sao_Paulo')::date,
      ADD COLUMN internal_note text CHECK (length(internal_note) <= 1000),
      ADD COLUMN version integer NOT NULL DEFAULT 1,
      ADD CHECK (status <> 'trialing' OR trial_ends_on IS NOT NULL)
    """,
    "REVOKE SELECT ON subscriptions FROM app_api, app_worker",
    f"GRANT SELECT ({VISIBLE}) ON subscriptions TO app_api, app_worker",
    "CREATE INDEX subscriptions_plan ON subscriptions (plan_id) WHERE status <> 'cancelled'",
    # O console conta as quadras ativas de uma arena por vez. Nome, preço e fotos continuam fora.
    f"CREATE POLICY platform_count ON courts FOR SELECT TO app_platform USING (tenant_id = {TENANT})",
    "GRANT SELECT (tenant_id, status, archived_at) ON courts TO app_platform",
]


def upgrade() -> None:
    for statement in STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
