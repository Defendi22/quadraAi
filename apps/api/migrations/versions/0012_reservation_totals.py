"""Jogos por período no console (seção 15.5). O console não lê reservas, só estas somas."""

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

# Pela data do jogo: um horário fixo cria várias reservas de uma vez, e contar pela criação
# mostraria um pico que não aconteceu. Falta também é jogo marcado.
FUNCTION = """
CREATE FUNCTION platform_reservation_totals(p_days integer)
RETURNS TABLE (
  total bigint, previous bigint, online bigint, staff bigint, recurring bigint, arenas bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT count(*) FILTER (WHERE g.recent),
    count(*) FILTER (WHERE NOT g.recent),
    count(*) FILTER (WHERE g.recent AND g.source = 'online'),
    count(*) FILTER (WHERE g.recent AND g.source = 'staff'),
    count(*) FILTER (WHERE g.recent AND g.source = 'recurring'),
    count(DISTINCT g.tenant_id) FILTER (WHERE g.recent)
  FROM (
    SELECT r.tenant_id, r.source, r.starts_at >= now() - make_interval(days => p_days) AS recent
    FROM public.tenants t
    JOIN public.reservations r ON r.tenant_id = t.id
    WHERE r.starts_at >= now() - make_interval(days => 2 * p_days) AND r.starts_at < now()
      AND r.status IN ('confirmed', 'completed', 'no_show')
  ) g
$$;
"""


def upgrade() -> None:
    op.execute(FUNCTION)
    op.execute("REVOKE ALL ON FUNCTION platform_reservation_totals(integer) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION platform_reservation_totals(integer) TO app_platform")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
