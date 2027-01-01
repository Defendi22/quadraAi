"""Pagamentos e devoluções registrados pela equipe (PLAN.md, seção 12.2)."""

from alembic import op

from quadraai.core.rls import protect_tenant_table

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

TABLES = """
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  reservation_id uuid NOT NULL,
  -- Devolução é um lançamento como os outros, só que sai do caixa.
  kind text NOT NULL CHECK (kind IN ('payment', 'refund')),
  method text NOT NULL CHECK (method IN ('pix', 'cash', 'credit_card', 'debit_card')),
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 1 AND 10000000),
  -- O dia em que o dinheiro entrou ou saiu, no calendário da arena. Pode ser antes do registro.
  paid_on date NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid REFERENCES users (id),
  void_reason text CHECK (length(void_reason) BETWEEN 2 AND 300),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES reservations (tenant_id, id),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL)),
  CHECK (voided_at IS NOT NULL OR void_reason IS NULL)
);
CREATE INDEX payments_by_reservation ON payments (tenant_id, reservation_id);
CREATE INDEX payments_by_day ON payments (tenant_id, paid_on, id);

-- A equipe deu a conta por resolvida sem o saldo fechar: não vai cobrar ou não vai devolver.
ALTER TABLE reservations ADD COLUMN account_closed_at timestamptz;
"""


def upgrade() -> None:
    op.execute(TABLES)
    for statement in protect_tenant_table("payments", api="SELECT, INSERT"):
        op.execute(statement)
    # Valor, forma e data não mudam depois de gravados. Um erro é cancelado e lançado de novo.
    op.execute("GRANT UPDATE (voided_at, voided_by, void_reason) ON payments TO app_api")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
