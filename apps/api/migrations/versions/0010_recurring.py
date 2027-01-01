"""Horário fixo semanal (PLAN.md, seção 11.8)."""

from alembic import op

from quadraai.core.rls import protect_tenant_table

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

TABLES = """
CREATE TABLE recurring_reservations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  court_id uuid NOT NULL,
  modality_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- O primeiro jogo. O dia da semana é o dele, então não há outra coluna que possa discordar.
  starts_on date NOT NULL,
  -- O último dia em que pode haver jogo. Nulo não tem fim marcado.
  ends_on date,
  start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  -- Por jogo. Vale enquanto o horário durar, mesmo que a tabela de preços mude.
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  price_breakdown jsonb NOT NULL,
  -- A última data já resolvida, com jogo ou pulada. A próxima é sete dias depois.
  generated_until date NOT NULL,
  created_by uuid REFERENCES users (id),
  -- Preenchido quando a equipe encerra na hora, sem data marcada.
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  FOREIGN KEY (tenant_id, modality_id) REFERENCES tenant_modalities (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  CHECK (ends_on >= starts_on),
  CHECK (generated_until >= starts_on AND (generated_until - starts_on) % 7 = 0)
);
CREATE INDEX recurring_reservations_by_court ON recurring_reservations (tenant_id, court_id)
  WHERE ended_at IS NULL;
CREATE INDEX recurring_reservations_by_customer ON recurring_reservations (tenant_id, customer_id)
  WHERE ended_at IS NULL;
-- Da rotina que percorre todas as arenas, então não começa por tenant_id.
CREATE INDEX recurring_reservations_due ON recurring_reservations (generated_until)
  WHERE ended_at IS NULL;

-- As datas em que o horário fixo não virou jogo.
CREATE TABLE recurring_skips (
  tenant_id uuid NOT NULL,
  recurring_id uuid NOT NULL,
  day date NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 2 AND 300),
  -- A equipe já sabe: aceitou pular ao criar, ou dispensou o aviso do que a rotina pulou.
  seen boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, recurring_id, day),
  FOREIGN KEY (tenant_id, recurring_id) REFERENCES recurring_reservations (tenant_id, id)
);

ALTER TABLE reservations
  ADD COLUMN recurring_id uuid,
  -- A data original, que não muda quando o jogo é reagendado.
  ADD COLUMN recurring_on date,
  ADD FOREIGN KEY (tenant_id, recurring_id) REFERENCES recurring_reservations (tenant_id, id),
  -- Repetir a geração não cria o mesmo jogo duas vezes.
  ADD UNIQUE (tenant_id, recurring_id, recurring_on),
  ADD CHECK ((source = 'recurring') = (recurring_id IS NOT NULL)),
  ADD CHECK ((recurring_id IS NULL) = (recurring_on IS NULL));
"""

# Devolve só os ids. O worker abre uma transação por horário, no contexto da arena.
FUNCTION = """
CREATE FUNCTION due_recurring(p_after uuid, p_window integer, p_limit integer)
RETURNS TABLE (tenant_id uuid, recurring_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT r.tenant_id, r.id FROM public.recurring_reservations r
  JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
  WHERE r.ended_at IS NULL AND r.id > p_after
    AND r.generated_until < CURRENT_DATE + p_window - 7
    AND (r.ends_on IS NULL OR r.generated_until + 7 <= r.ends_on)
  ORDER BY r.id LIMIT p_limit
$$;
"""


def upgrade() -> None:
    op.execute(TABLES)
    for table, api in {
        "recurring_reservations": "SELECT, INSERT, UPDATE",
        "recurring_skips": "SELECT, INSERT, UPDATE",
    }.items():
        for statement in protect_tenant_table(table, api=api):
            op.execute(statement)
    op.execute(FUNCTION)
    signature = "due_recurring(uuid, integer, integer)"
    op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO app_worker")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
