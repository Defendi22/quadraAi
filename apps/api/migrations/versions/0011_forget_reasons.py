"""Anonimizar também apaga os motivos escritos no histórico das reservas (seção 16.4)."""

from alembic import op

from quadraai.core.rls import TENANT

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

# A API só insere no histórico. Esta função é a única exceção: apaga, nunca troca, e só vale para
# quem já foi anonimizado na arena do contexto.
FUNCTION = f"""
CREATE FUNCTION forget_customer_reasons(p_customer uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  UPDATE public.reservation_status_history h SET reason = NULL
  FROM public.reservations r
  JOIN public.customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
  WHERE c.tenant_id = {TENANT} AND c.id = p_customer AND c.anonymized_at IS NOT NULL
    AND h.tenant_id = r.tenant_id AND h.reservation_id = r.id AND h.reason IS NOT NULL
$$;
"""

# Quem já tinha sido anonimizado antes desta correção.
PAST = """
UPDATE reservation_status_history h SET reason = NULL
FROM reservations r
JOIN customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
WHERE c.anonymized_at IS NOT NULL
  AND h.tenant_id = r.tenant_id AND h.reservation_id = r.id AND h.reason IS NOT NULL
"""


def upgrade() -> None:
    op.execute(FUNCTION)
    op.execute("REVOKE ALL ON FUNCTION forget_customer_reasons(uuid) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION forget_customer_reasons(uuid) TO app_api")
    op.execute(PAST)


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
