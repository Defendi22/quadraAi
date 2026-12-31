"""Console: quais arenas ainda não têm proprietário ativo.

app_platform só lê vínculos de um tenant por vez. A função devolve apenas os IDs das
arenas, sem expor quem trabalha em cada uma.
"""

from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    CREATE FUNCTION platform_tenants_without_owner() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT t.id FROM public.tenants t
      WHERE t.status <> 'cancelled' AND NOT EXISTS (
        SELECT 1 FROM public.tenant_users m
        JOIN public.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
        WHERE m.tenant_id = t.id AND m.status = 'active' AND r.key = 'owner'
      )
    $$
    """)
    op.execute("REVOKE ALL ON FUNCTION platform_tenants_without_owner() FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION platform_tenants_without_owner() TO app_platform")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
