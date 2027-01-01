-- Repete customers.service.anonymize_customer em quem voltou com um backup antigo.
-- Mudou lá, mude aqui. Recebe a lista, em CSV, pela entrada padrão.
\set QUIET on
\pset footer off
BEGIN;
CREATE TEMP TABLE forgotten (tenant_id uuid, customer_id uuid, anonymized_at timestamptz);
\copy forgotten FROM pstdin (FORMAT csv)

CREATE TEMP TABLE returned AS
  SELECT c.tenant_id, c.id AS customer_id, min(f.anonymized_at) AS anonymized_at
  FROM forgotten f JOIN customers c ON c.tenant_id = f.tenant_id AND c.id = f.customer_id
  WHERE c.anonymized_at IS NULL
  GROUP BY c.tenant_id, c.id;

UPDATE customers c SET name = 'Cliente anonimizado', phone = NULL, email = NULL, notes = NULL,
  marketing_consent_at = NULL, is_blocked = false, anonymized_at = r.anonymized_at,
  version = c.version + 1, updated_at = now()
FROM returned r WHERE c.tenant_id = r.tenant_id AND c.id = r.customer_id;

-- Um backup de antes da última migration pode não ter todas as colunas.
DO $$
DECLARE field text;
BEGIN
  FOR field IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'reservations'
      AND column_name IN ('customer_notes', 'internal_notes', 'cancel_reason', 'contact_email')
  LOOP
    EXECUTE format(
      'UPDATE reservations v SET %1$I = NULL FROM returned r WHERE v.tenant_id = r.tenant_id'
      ' AND v.customer_id = r.customer_id AND v.%1$I IS NOT NULL', field);
  END LOOP;
  IF to_regclass('public.payments') IS NOT NULL THEN
    UPDATE payments p SET void_reason = NULL
    FROM reservations v JOIN returned r ON r.tenant_id = v.tenant_id AND r.customer_id = v.customer_id
    WHERE p.tenant_id = v.tenant_id AND p.reservation_id = v.id AND p.void_reason IS NOT NULL;
  END IF;
END $$;

UPDATE reservation_status_history h SET reason = NULL
FROM reservations v JOIN returned r ON r.tenant_id = v.tenant_id AND r.customer_id = v.customer_id
WHERE h.tenant_id = v.tenant_id AND h.reservation_id = v.id AND h.reason IS NOT NULL;

-- O horário fixo já tinha sido encerrado. Sem isto, o sistema voltaria a marcar jogos.
UPDATE recurring_reservations s SET ended_at = now(), updated_at = now()
FROM returned r WHERE s.tenant_id = r.tenant_id AND s.customer_id = r.customer_id
  AND s.ended_at IS NULL AND (s.ends_on IS NULL OR s.generated_until + 7 <= s.ends_on);

INSERT INTO audit_logs (tenant_id, actor_kind, action, entity_type, entity_id)
SELECT tenant_id, 'system', 'customer.anonymized', 'customer', customer_id FROM returned;
COMMIT;

SELECT (SELECT count(DISTINCT customer_id) FROM forgotten) AS "na lista",
  (SELECT count(*) FROM returned) AS "anonimizados de novo",
  (SELECT count(*) FROM reservations v JOIN returned r USING (tenant_id, customer_id)
   WHERE v.starts_at > now() AND v.status IN ('pending_approval', 'awaiting_payment', 'confirmed'))
   AS "jogos futuros deles, para a arena conferir";
