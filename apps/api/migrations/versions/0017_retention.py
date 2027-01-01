"""Prazos de guarda da seção 16.4 que ninguém cumpria: acessos, auditoria e links usados."""

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

# O worker não apaga auditoria nem sessões. Ele só pode chamar esta função, com os prazos fixos.
STATEMENTS = """
CREATE FUNCTION purge_expired_records() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  DELETE FROM public.auth_sessions WHERE created_at < now() - interval '6 months'
    AND expires_at < now();
  DELETE FROM public.user_tokens WHERE COALESCE(used_at, expires_at) < now() - interval '30 days';
  UPDATE public.audit_logs SET ip = NULL
    WHERE ip IS NOT NULL AND created_at < now() - interval '6 months';
  DELETE FROM public.audit_logs WHERE created_at < now() - interval '24 months';
$$;
"""


def upgrade() -> None:
    op.execute(STATEMENTS)
    op.execute("REVOKE ALL ON FUNCTION purge_expired_records() FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION purge_expired_records() TO app_worker")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
