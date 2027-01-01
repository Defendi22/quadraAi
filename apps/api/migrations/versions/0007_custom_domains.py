"""Domínio próprio: prazos, resultado da última conferência e fila de conferências (seção 8.2)."""

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

STATEMENTS = [
    """
    ALTER TABLE tenant_domains
      -- Desde quando está nesta situação. Os prazos de 7 e de 14 dias contam daqui.
      ADD COLUMN status_since timestamptz NOT NULL DEFAULT now(),
      -- Pedido feito no painel. Está em andamento enquanto for mais novo que last_checked_at.
      ADD COLUMN check_requested_at timestamptz,
      -- Nulo quando não há mais o que conferir.
      ADD COLUMN next_check_at timestamptz,
      -- Por que o DNS ainda não traz ninguém até aqui. Nulo quando está certo.
      ADD COLUMN pointing_error text,
      ADD COLUMN found_address text CHECK (length(found_address) <= 200),
      ADD COLUMN certificate_expires_at timestamptz
    """,
    "UPDATE tenant_domains SET next_check_at = now()"
    " WHERE kind = 'custom' AND status NOT IN ('failed', 'disabled')",
    # Até aqui, só a plataforma desativava endereços.
    "UPDATE tenant_domains SET last_error = 'blocked' WHERE status = 'disabled'",
    "CREATE INDEX tenant_domains_next_check ON tenant_domains (next_check_at)"
    " WHERE next_check_at IS NOT NULL",
    # O worker muda a situação do endereço, e isso renova a página pública guardada.
    "GRANT UPDATE (config_version, updated_at) ON tenants TO app_worker",
    # As duas consultas do worker que passam de um tenant. Devolvem o mínimo.
    """
    CREATE FUNCTION claim_domain_checks(p_limit integer)
    RETURNS TABLE (tenant_id uuid, domain_id uuid)
    LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
      -- O prazo de 10 minutos devolve o endereço à fila se o processo cair no meio.
      UPDATE public.tenant_domains d SET next_check_at = now() + interval '10 minutes'
      WHERE d.id IN (
        SELECT x.id FROM public.tenant_domains x
        JOIN public.tenants t ON t.id = x.tenant_id AND t.status <> 'cancelled'
        WHERE x.next_check_at <= now() AND x.kind = 'custom'
        ORDER BY x.next_check_at LIMIT p_limit FOR UPDATE OF x SKIP LOCKED
      )
      RETURNING d.tenant_id, d.id
    $$
    """,
    """
    CREATE FUNCTION find_domain_holder(p_hostname text, p_except_tenant uuid)
    RETURNS TABLE (tenant_id uuid, domain_id uuid, verification_token text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT d.tenant_id, d.id, d.verification_token FROM public.tenant_domains d
      WHERE d.hostname = p_hostname AND d.tenant_id <> p_except_tenant
        AND d.status IN ('active', 'degraded')
    $$
    """,
    *[
        statement
        for signature in ("claim_domain_checks(integer)", "find_domain_holder(text, uuid)")
        for statement in (
            f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC",
            f"GRANT EXECUTE ON FUNCTION {signature} TO app_worker",
        )
    ],
]


def upgrade() -> None:
    for statement in STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
