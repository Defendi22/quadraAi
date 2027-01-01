"""Reservas, bloqueios e a garantia contra conflito (PLAN.md, seções 11 e 13.7)."""

from alembic import op

from quadraai.core.rls import protect_tenant_table

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

TABLES = """
CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{6}$'),
  court_id uuid NOT NULL,
  modality_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  -- Preparo da quadra depois do jogo. Fica gravado para o reagendamento não depender da regra atual.
  buffer_minutes smallint NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 1440),
  status text NOT NULL CHECK (status IN (
    'pending_approval', 'awaiting_payment', 'confirmed', 'completed', 'no_show',
    'rejected', 'expired', 'cancelled')),
  source text NOT NULL CHECK (source IN ('online', 'staff', 'recurring')),
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  -- Cópias do que valia na criação. São registro histórico e não alimentam regra nenhuma.
  price_breakdown jsonb NOT NULL,
  policy_snapshot jsonb NOT NULL,
  deposit_cents integer NOT NULL DEFAULT 0 CHECK (deposit_cents BETWEEN 0 AND total_cents),
  payment_method_key text,
  expires_at timestamptz,
  access_token_hash text UNIQUE,
  reschedule_count smallint NOT NULL DEFAULT 0,
  customer_notes text CHECK (length(customer_notes) <= 500),
  internal_notes text CHECK (length(internal_notes) <= 1000),
  cancelled_at timestamptz,
  cancelled_by_kind text CHECK (cancelled_by_kind IN ('customer', 'staff', 'system')),
  cancel_reason text CHECK (length(cancel_reason) <= 300),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  FOREIGN KEY (tenant_id, modality_id) REFERENCES tenant_modalities (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '24 hours'),
  -- Só o que espera resposta tem prazo.
  CHECK ((status IN ('pending_approval', 'awaiting_payment')) = (expires_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_by_kind IS NOT NULL))
);
CREATE INDEX reservations_by_start ON reservations (tenant_id, starts_at, id);
CREATE INDEX reservations_by_court ON reservations (tenant_id, court_id, starts_at);
CREATE INDEX reservations_by_customer ON reservations (tenant_id, customer_id, starts_at DESC);
-- Da rotina que percorre todas as arenas, então não começam por tenant_id.
CREATE INDEX reservations_expiring ON reservations (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX reservations_ending ON reservations (ends_at) WHERE status = 'confirmed';

CREATE TABLE reservation_status_history (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  from_status text,
  to_status text NOT NULL,
  -- Preenchidos quando a reserva mudou de horário ou de quadra.
  previous_period tstzrange,
  previous_court_id uuid,
  actor_kind text NOT NULL CHECK (actor_kind IN ('customer', 'staff', 'system')),
  actor_user_id uuid REFERENCES users (id),
  reason text CHECK (length(reason) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES reservations (tenant_id, id),
  FOREIGN KEY (tenant_id, previous_court_id) REFERENCES courts (tenant_id, id)
);
CREATE INDEX reservation_status_history_list
  ON reservation_status_history (tenant_id, reservation_id, id);

CREATE TABLE blocked_periods (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  court_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 2 AND 120),
  created_by uuid REFERENCES users (id),
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '366 days')
);
CREATE INDEX blocked_periods_list ON blocked_periods (tenant_id, ends_at)
  WHERE removed_at IS NULL;

-- Tudo que ocupa uma quadra passa por aqui, porque a constraint só enxerga uma tabela (ADR-005).
CREATE TABLE court_allocations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  court_id uuid NOT NULL,
  reservation_id uuid,
  blocked_period_id uuid,
  period tstzrange NOT NULL,
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES reservations (tenant_id, id),
  FOREIGN KEY (tenant_id, blocked_period_id) REFERENCES blocked_periods (tenant_id, id),
  CHECK (num_nonnulls(reservation_id, blocked_period_id) = 1),
  CHECK (NOT isempty(period) AND NOT lower_inf(period) AND NOT upper_inf(period)
    AND lower_inc(period) AND NOT upper_inc(period)),
  CONSTRAINT court_allocations_no_overlap EXCLUDE USING gist (court_id WITH =, period WITH &&)
);
CREATE INDEX court_allocations_reservation ON court_allocations (tenant_id, reservation_id);
CREATE INDEX court_allocations_block ON court_allocations (tenant_id, blocked_period_id);

-- Guarda só o que foi criado, e não a resposta: a cópia dela sobreviveria à anonimização.
CREATE TABLE idempotency_keys (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  scope text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  resource_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, scope, key)
);
CREATE INDEX idempotency_keys_expiring ON idempotency_keys (expires_at);
"""

# Rotinas do worker que passam de um tenant. Devolvem o mínimo.
FUNCTIONS = """
CREATE FUNCTION due_reservations(p_limit integer)
RETURNS TABLE (tenant_id uuid, reservation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  (SELECT r.tenant_id, r.id FROM public.reservations r
   WHERE r.expires_at <= now() ORDER BY r.expires_at LIMIT p_limit)
  UNION ALL
  (SELECT r.tenant_id, r.id FROM public.reservations r
   WHERE r.status = 'confirmed' AND r.ends_at <= now() ORDER BY r.ends_at LIMIT p_limit)
$$;

CREATE FUNCTION purge_reservation_leftovers() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
  DELETE FROM public.court_allocations WHERE upper(period) < now() - interval '30 days';
  DELETE FROM public.idempotency_keys WHERE expires_at < now();
$$;

-- Reservas e bloqueios futuros precisam bater com as alocações. O esperado é sempre zero.
CREATE FUNCTION count_allocation_mismatches() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH expected AS (
    SELECT r.id, r.court_id,
      tstzrange(r.starts_at, r.ends_at + make_interval(mins => r.buffer_minutes)) AS period
    FROM public.reservations r
    WHERE r.ends_at > now() AND r.status NOT IN ('rejected', 'expired', 'cancelled')
    UNION ALL
    SELECT b.id, b.court_id, tstzrange(b.starts_at, b.ends_at)
    FROM public.blocked_periods b WHERE b.ends_at > now() AND b.removed_at IS NULL
  ), found AS (
    SELECT COALESCE(a.reservation_id, a.blocked_period_id) AS id, a.court_id, a.period
    FROM public.court_allocations a
    LEFT JOIN public.reservations r ON r.id = a.reservation_id
    LEFT JOIN public.blocked_periods b ON b.id = a.blocked_period_id
    WHERE COALESCE(r.ends_at, b.ends_at) > now()
  )
  SELECT count(*) FROM expected e FULL JOIN found f USING (id, court_id, period)
  WHERE e.period IS NULL OR f.period IS NULL
$$;
"""


def upgrade() -> None:
    op.execute(TABLES)
    # Reserva e bloqueio mudam de situação e nunca são apagados. O histórico só recebe linhas.
    grants = {
        "reservations": "SELECT, INSERT, UPDATE",
        "reservation_status_history": "SELECT, INSERT",
        "blocked_periods": "SELECT, INSERT, UPDATE",
        "court_allocations": "SELECT, INSERT, UPDATE, DELETE",
        "idempotency_keys": "SELECT, INSERT",
    }
    for table, api in grants.items():
        for statement in protect_tenant_table(table, api=api):
            op.execute(statement)
    op.execute(FUNCTIONS)
    for signature in (
        "due_reservations(integer)",
        "purge_reservation_leftovers()",
        "count_allocation_mismatches()",
    ):
        op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO app_worker")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
