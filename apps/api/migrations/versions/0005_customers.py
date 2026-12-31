"""Clientes finais de cada arena (PLAN.md, seções 13.7 e 16.4)."""

from alembic import op

from quadraai.core.rls import protect_tenant_table

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

TABLES = """
CREATE EXTENSION IF NOT EXISTS unaccent;

-- "José" e "jose" são a mesma busca. O dicionário vai com o esquema para a função não depender
-- do search_path, que é o que permite declará-la imutável e usá-la em coluna gerada.
CREATE FUNCTION search_key(value text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN lower(public.unaccent('public.unaccent'::regdictionary, value));

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  name_key text NOT NULL GENERATED ALWAYS AS (search_key(name)) STORED,
  phone text CHECK (phone ~ '^\\+[1-9][0-9]{7,14}$'),
  email text CHECK (length(email) <= 254 AND email = lower(email)),
  -- Uso interno da equipe. Nunca sai na API pública.
  notes text CHECK (length(notes) <= 1000),
  marketing_consent_at timestamptz,
  is_blocked boolean NOT NULL DEFAULT false,
  anonymized_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT customers_phone UNIQUE (tenant_id, phone),
  CHECK (anonymized_at IS NULL
    OR num_nonnulls(phone, email, notes, marketing_consent_at) = 0)
);
CREATE INDEX customers_list ON customers (tenant_id, name_key, id) WHERE anonymized_at IS NULL;
"""


def upgrade() -> None:
    op.execute(TABLES)
    # Cliente é anonimizado, nunca apagado: as reservas dele continuam contando. O console não lê.
    for statement in protect_tenant_table("customers", api="SELECT, INSERT, UPDATE"):
        op.execute(statement)


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
