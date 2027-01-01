"""O lembrete só é dispensado por quem de fato recebeu outro e-mail (PLAN.md, seção 12.7)."""

from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

STATEMENTS = """
CREATE INDEX notifications_by_recurring ON notifications (tenant_id, recurring_id)
  WHERE channel = 'email' AND recurring_id IS NOT NULL;

-- Jogos confirmados cuja hora de lembrar chegou. Quem recebeu outro e-mail depois dessa hora não
-- precisa do lembrete. Uma mudança recém-feita espera, porque o aviso dela pode estar a caminho.
CREATE OR REPLACE FUNCTION due_reminders(p_hours integer, p_after uuid, p_limit integer)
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
      WHERE h.tenant_id = r.tenant_id AND h.reservation_id = r.id
        AND h.created_at > now() - interval '10 minutes'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.notifications n
      WHERE n.tenant_id = r.tenant_id AND n.channel = 'email' AND n.recipient = 'customer'
        AND (n.reservation_id = r.id OR n.recurring_id = r.recurring_id)
        AND n.event <> 'reminder' AND n.status IN ('queued', 'sent') AND n.created_at > due.at
        -- Um e-mail de antes da última troca de horário fala do horário antigo.
        AND NOT EXISTS (
          SELECT 1 FROM public.reservation_status_history h
          WHERE h.tenant_id = r.tenant_id AND h.reservation_id = r.id
            AND h.previous_period IS NOT NULL AND h.created_at > n.created_at
            AND split_part(n.dedupe_key, ':', 1) <> h.id::text
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.notifications n WHERE n.tenant_id = r.tenant_id
        AND n.dedupe_key = 'reminder:' || r.id || ':' || extract(epoch FROM r.starts_at)::bigint
    )
  ORDER BY r.id LIMIT p_limit
$$;
"""


def upgrade() -> None:
    op.execute(STATEMENTS)


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
