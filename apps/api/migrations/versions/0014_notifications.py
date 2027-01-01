"""Avisos no painel, e-mails de reserva e lembretes (PLAN.md, seção 12.7)."""

from alembic import op

from quadraai.core.rls import protect_tenant_table

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

TABLES = """
-- Só o que a arena mudou. Sem linha, vale o padrão do código.
CREATE TABLE notification_settings (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  key text NOT NULL,
  enabled boolean NOT NULL,
  -- Antecedência do lembrete.
  hours_before smallint CHECK (hours_before BETWEEN 1 AND 72),
  -- Recado da arena, que entra no e-mail do cliente.
  note text CHECK (length(note) BETWEEN 2 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

-- Uma linha por destinatário. O endereço de e-mail não é copiado: ele é lido na hora do envio.
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  event text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('panel', 'email')),
  recipient text NOT NULL CHECK (recipient IN ('customer', 'staff')),
  -- Quem lê no painel. O e-mail da equipe vai para o endereço da arena.
  user_id uuid REFERENCES users (id),
  reservation_id uuid,
  recurring_id uuid,
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  -- O mesmo acontecimento nunca avisa a mesma pessoa duas vezes.
  dedupe_key text NOT NULL,
  error text,
  sent_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, dedupe_key),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES reservations (tenant_id, id),
  FOREIGN KEY (tenant_id, recurring_id) REFERENCES recurring_reservations (tenant_id, id),
  CHECK ((channel = 'panel') = (user_id IS NOT NULL)),
  CHECK (num_nonnulls(reservation_id, recurring_id) = 1)
);
CREATE INDEX notifications_inbox ON notifications (tenant_id, user_id, id)
  WHERE channel = 'panel';
CREATE INDEX notifications_by_reservation ON notifications (tenant_id, reservation_id)
  WHERE channel = 'email';
CREATE INDEX notifications_by_age ON notifications (created_at);

-- O e-mail digitado na página, quando não é o do cadastro: qualquer um pode digitar o celular de
-- outra pessoa, então o cadastro não muda.
ALTER TABLE reservations ADD COLUMN contact_email text CHECK (length(contact_email) <= 254);
CREATE INDEX reservations_reminding ON reservations (starts_at) WHERE status = 'confirmed';
"""

FUNCTIONS = """
-- Jogos confirmados cuja hora de lembrar chegou. Quem reservou ou teve mudança depois dessa hora
-- acabou de receber um e-mail e não precisa de outro.
CREATE FUNCTION due_reminders(p_hours integer, p_after uuid, p_limit integer)
RETURNS TABLE (tenant_id uuid, reservation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT r.tenant_id, r.id FROM public.reservations r
  JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
  JOIN public.tenant_modules m ON m.tenant_id = r.tenant_id
    AND m.module_key = 'auto_notifications' AND m.enabled
  JOIN public.customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
  LEFT JOIN public.notification_settings s ON s.tenant_id = r.tenant_id
    AND s.key = 'customer_reminder'
  CROSS JOIN LATERAL (
    SELECT r.starts_at - make_interval(hours => COALESCE(s.hours_before::integer, p_hours)) AS at
  ) due
  WHERE r.status = 'confirmed' AND r.id > p_after
    AND r.starts_at > now() AND r.starts_at <= now() + interval '72 hours' AND due.at <= now()
    AND COALESCE(s.enabled, true)
    AND COALESCE(r.contact_email, c.email) IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.reservation_status_history h
      WHERE h.tenant_id = r.tenant_id AND h.reservation_id = r.id AND h.created_at > due.at
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.notifications n WHERE n.tenant_id = r.tenant_id
        AND n.dedupe_key = 'reminder:' || r.id || ':' || extract(epoch FROM r.starts_at)::bigint
    )
  ORDER BY r.id LIMIT p_limit
$$;

CREATE FUNCTION purge_notifications() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
  DELETE FROM public.notifications WHERE created_at < now() - interval '180 days'
$$;
"""


def upgrade() -> None:
    op.execute(TABLES)
    for table, api in {
        "notification_settings": "SELECT, INSERT, UPDATE",
        # Quem cria e envia é o worker. O painel só lê e marca como lido.
        "notifications": "SELECT",
    }.items():
        for statement in protect_tenant_table(table, api=api):
            op.execute(statement)
    op.execute("GRANT UPDATE (read_at) ON notifications TO app_api")
    op.execute("GRANT INSERT, UPDATE ON notifications TO app_worker")
    op.execute(FUNCTIONS)
    for signature in ("due_reminders(integer, uuid, integer)", "purge_notifications()"):
        op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO app_worker")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
