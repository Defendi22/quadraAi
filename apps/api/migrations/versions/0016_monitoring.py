"""Totais para as métricas (PLAN.md, seção 17.4). Só somas, sem dizer de qual arena."""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

STATEMENTS = """
-- A validade dos certificados vai encurtar, então o alerta usa a proporção, e não dias fixos.
ALTER TABLE tenant_domains ADD COLUMN certificate_starts_at timestamptz;

-- As métricas olham a fila a cada 30 segundos, e as tarefas prontas ficam 7 dias na tabela.
CREATE INDEX outbox_events_unfinished ON outbox_events (status) WHERE status <> 'done';

CREATE FUNCTION outbox_totals()
RETURNS TABLE (pending bigint, retrying bigint, dead bigint, delay_seconds double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT count(*) FILTER (WHERE e.status = 'pending'),
    count(*) FILTER (WHERE e.status = 'pending' AND e.last_error IS NOT NULL),
    count(*) FILTER (WHERE e.status = 'dead'),
    -- Quem espera a próxima tentativa não está atrasado: a hora dele ainda não chegou.
    COALESCE(extract(epoch FROM now() - min(e.available_at)
      FILTER (WHERE e.status = 'pending' AND e.available_at <= now())), 0)::double precision
  FROM public.outbox_events e WHERE e.status <> 'done'
$$;

-- Domínios próprios no ar com menos de 1/4 da validade, ou sem certificado (seção 8.4).
CREATE FUNCTION certificate_totals()
RETURNS TABLE (at_risk bigint, next_expiry timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT count(*) FILTER (WHERE d.certificate_expires_at IS NULL
      OR d.certificate_expires_at - now() < (d.certificate_expires_at
        -- Conferido antes desta coluna existir, quando a validade era de 90 dias.
        - COALESCE(d.certificate_starts_at, d.certificate_expires_at - interval '90 days')) / 4),
    min(d.certificate_expires_at)
  FROM public.tenant_domains d
  JOIN public.tenants t ON t.id = d.tenant_id AND t.status <> 'cancelled'
  WHERE d.kind = 'custom' AND d.status = 'active'
$$;
"""


def upgrade() -> None:
    op.execute(STATEMENTS)
    for signature in ("outbox_totals()", "certificate_totals()"):
        op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO app_worker")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
