-- Meses de movimento para as arenas do teste. Chamado por seed.py, em uma transação.
-- A primeira arena é a grande: 20 quadras e 18 meses. As outras têm de 2 a 8 quadras e 6 meses.
SELECT setseed(0.5);
SET LOCAL synchronous_commit = off;
SET LOCAL work_mem = '128MB';

CREATE TEMP TABLE arena AS
SELECT t.id AS tenant_id, t.slug, row_number() OVER (ORDER BY t.slug) AS n FROM tenants t;
ALTER TABLE arena ADD courts integer, ADD first_day date, ADD people integer;
UPDATE arena SET courts = CASE WHEN n = 1 THEN 20 ELSE 2 + (n * 3) % 7 END,
  first_day = current_date - CASE WHEN n = 1 THEN 540 ELSE 180 END,
  people = CASE WHEN n = 1 THEN 8000 ELSE 600 END;

-- Configuração -----------------------------------------------------------------------------
UPDATE tenants SET published_at = now() - interval '6 months', config_version = 2;
UPDATE tenant_settings s SET city = 'Campinas', state = 'SP', whatsapp = '+5519999990000',
  email = 'contato@' || a.slug || '.example.com', address_line = 'Rua do Teste, 100',
  description = repeat('Quadras cobertas, vestiário e estacionamento. ', 5)
FROM arena a WHERE a.tenant_id = s.tenant_id;
INSERT INTO tenant_modules (tenant_id, module_key, enabled)
SELECT a.tenant_id, m.key, true FROM arena a,
  unnest(ARRAY['recurring', 'finance', 'auto_notifications']) AS m (key)
ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;
-- O módulo financeiro só cobra jogos de depois de ligado.
UPDATE tenant_modules SET updated_at = now() - interval '2 years';
UPDATE tenant_payment_settings s SET policy = 'deposit', deposit_type = 'percent', deposit_value = 30
FROM arena a WHERE a.tenant_id = s.tenant_id AND a.n % 3 = 0;
UPDATE booking_rules r SET requires_approval = true
FROM arena a WHERE a.tenant_id = r.tenant_id AND a.n % 10 = 0;
INSERT INTO tenant_modalities (tenant_id, catalog_id, name, icon, position)
SELECT a.tenant_id, m.id, m.name, m.icon, m.position
FROM arena a, (SELECT *, row_number() OVER (ORDER BY key) AS position FROM modality_catalog
               ORDER BY key LIMIT 3) m;
INSERT INTO tenant_facilities (tenant_id, catalog_id, name, icon, position)
SELECT a.tenant_id, f.id, f.name, f.icon, f.position
FROM arena a, (SELECT *, row_number() OVER (ORDER BY key) AS position FROM facility_catalog
               ORDER BY key LIMIT 6) f;
INSERT INTO courts (tenant_id, name, base_price_cents, position, is_covered, has_lighting)
SELECT a.tenant_id, 'Quadra ' || i, 9000 + 1000 * (i % 4), i, i % 2 = 0, true
FROM arena a, generate_series(1, a.courts) i;
INSERT INTO court_modalities (tenant_id, court_id, modality_id)
SELECT c.tenant_id, c.id, m.id FROM courts c
JOIN tenant_modalities m ON m.tenant_id = c.tenant_id AND m.position IN (1, 2 + c.position % 2);
INSERT INTO pricing_rules
  (tenant_id, name, weekdays, start_minute, end_minute, price_cents, priority)
SELECT a.tenant_id, r.* FROM arena a, (VALUES
  ('Noite', ARRAY[1, 2, 3, 4, 5]::smallint[], 1080, 1320, 18000, 1),
  ('Fim de semana', ARRAY[0, 6]::smallint[], 480, 1320, 16000, 1),
  ('Manhã', ARRAY[1, 2, 3, 4, 5]::smallint[], 480, 720, 7000, 1)) r;

INSERT INTO customers (tenant_id, name, phone, email, created_at)
SELECT a.tenant_id,
  (ARRAY['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Gabriela', 'Heitor', 'Inês',
    'João', 'Karina', 'Lucas', 'Marina', 'Nélson', 'Otávia', 'Paulo'])[1 + i % 16] || ' ' ||
  (ARRAY['Silva', 'Souza', 'Oliveira', 'Lima', 'Araújo', 'Pereira', 'Costa', 'Ramos',
    'Duarte', 'Nunes', 'Prado', 'Tavares', 'Moraes'])[1 + i % 13] || ' ' || i,
  '+55119' || lpad(i::text, 8, '0'),
  CASE WHEN i % 5 < 3 THEN 'cliente' || i || '@example.com' END, a.first_day
FROM arena a, generate_series(1, a.people) i;
CREATE TEMP TABLE person AS
SELECT c.tenant_id, c.id, row_number() OVER (PARTITION BY c.tenant_id ORDER BY c.id) - 1 AS n,
  c.email FROM customers c;
CREATE UNIQUE INDEX ON person (tenant_id, n);

-- Horários ---------------------------------------------------------------------------------
-- Cerca de 8 jogos por quadra e por dia, como na conta da seção 5.1 do plano, e mais cheio à noite.
-- Nos dias seguintes a agenda vai ficando vazia. Os horários fixos valem até oito semanas à frente.
CREATE TEMP TABLE slot AS
SELECT s.*, (s.hour >= 18 AND s.weekly < 0.25) AS recurring,
  (s.day + make_interval(hours => s.hour)) AT TIME ZONE 'America/Sao_Paulo' AS starts_at
FROM (
  SELECT c.tenant_id, c.id AS court_id, a.people, d.day, h.hour, a.first_day,
    extract(dow FROM d.day)::integer AS weekday, random() AS luck, random() AS other, random() AS fate,
    (hashtextextended(c.id::text || extract(dow FROM d.day) || ':' || h.hour, 7) & 1023) / 1024.0
      AS weekly
  FROM arena a JOIN courts c ON c.tenant_id = a.tenant_id
  CROSS JOIN LATERAL (
    SELECT g::date AS day FROM generate_series(a.first_day, current_date + 55, '1 day') g) d
  CROSS JOIN generate_series(8, 21) AS h (hour)
) s;
DELETE FROM slot WHERE NOT recurring AND (day > current_date + 30 OR luck >
  CASE WHEN hour >= 18 THEN 0.85 ELSE 0.45 END
  * CASE WHEN day > current_date THEN 0.15 + 0.85 * exp((current_date - day) / 8.0) ELSE 1 END);

INSERT INTO recurring_reservations (tenant_id, court_id, modality_id, customer_id, starts_on,
  start_minute, duration_minutes, price_cents, price_breakdown, generated_until, created_at)
SELECT s.tenant_id, s.court_id,
  (SELECT x.modality_id FROM court_modalities x
   WHERE x.tenant_id = s.tenant_id AND x.court_id = s.court_id LIMIT 1),
  p.id, min(s.day), s.hour * 60, 60, 18000, '[]', max(s.day), min(s.first_day)
FROM slot s JOIN person p ON p.tenant_id = s.tenant_id
  AND p.n = (hashtextextended(s.court_id::text || s.weekday || s.hour, 9) & 1048575) % s.people
WHERE s.recurring
GROUP BY s.tenant_id, s.court_id, s.weekday, s.hour, p.id;

CREATE TEMP TABLE game AS
SELECT uuidv7(x.created_at - now()) AS id, x.* FROM (
  SELECT s.tenant_id, s.court_id, s.starts_at, s.day, s.recurring, s.other,
    w.id AS recurring_id, COALESCE(w.customer_id, p.id) AS customer_id,
    row_number() OVER (PARTITION BY s.tenant_id ORDER BY s.starts_at, s.court_id) AS n,
    COALESCE(m.modality_id, w.modality_id) AS modality_id,
    least(now() - interval '1 minute' * (1 + 600 * s.other),
      s.starts_at - interval '1 day' * (0.1 + 9 * random())) AS created_at,
    CASE WHEN s.recurring THEN 'recurring' WHEN random() < 0.6 THEN 'online' ELSE 'staff' END
      AS source,
    CASE WHEN s.starts_at + interval '1 hour' < now() THEN
        CASE WHEN s.fate < 0.06 THEN 'cancelled' WHEN s.fate < 0.1 THEN 'no_show'
          ELSE 'completed' END
      WHEN s.fate < 0.05 THEN 'cancelled' ELSE 'confirmed' END AS status
  FROM slot s
  LEFT JOIN recurring_reservations w ON s.recurring AND w.tenant_id = s.tenant_id
    AND w.court_id = s.court_id AND w.start_minute = s.hour * 60
    AND extract(dow FROM w.starts_on) = s.weekday
  LEFT JOIN person p ON NOT s.recurring AND p.tenant_id = s.tenant_id
    AND p.n = floor(s.other * s.people)
  CROSS JOIN LATERAL (SELECT x.modality_id FROM court_modalities x
    WHERE x.tenant_id = s.tenant_id AND x.court_id = s.court_id LIMIT 1) m
) x;

INSERT INTO reservations (id, tenant_id, code, court_id, modality_id, customer_id, starts_at,
  ends_at, status, source, total_cents, deposit_cents, price_breakdown, policy_snapshot,
  payment_method_key, recurring_id, recurring_on, access_token_hash, access_token_encrypted,
  cancelled_at, cancelled_by_kind, created_at, updated_at)
SELECT g.id, g.tenant_id, upper(lpad(to_hex(g.n), 6, '0')), g.court_id, g.modality_id,
  g.customer_id, g.starts_at, g.starts_at + interval '1 hour', g.status, g.source, 12000, 0,
  '[{"name": "Preço da quadra", "minutes": 60, "price_cents": 12000, "rule_id": null}]',
  '{"cancel_until_minutes": 1440, "reschedule_until_minutes": 1440, "max_reschedules": 1,
    "late_tolerance_minutes": 15}',
  CASE WHEN g.source = 'online' THEN 'pix' END, g.recurring_id,
  CASE WHEN g.recurring THEN g.day END,
  encode(sha256(g.id::text::bytea), 'hex'), current_setting('carga.link'),
  CASE WHEN g.status = 'cancelled' THEN g.created_at + interval '1 minute' END,
  CASE WHEN g.status = 'cancelled' THEN 'customer' END, g.created_at, g.created_at
FROM game g;

-- O que passou há mais de 30 dias já foi apagado pela limpeza do worker.
INSERT INTO court_allocations (tenant_id, court_id, reservation_id, period)
SELECT tenant_id, court_id, id, tstzrange(starts_at, ends_at) FROM reservations
WHERE status <> 'cancelled' AND ends_at > now() - interval '30 days';

INSERT INTO reservation_status_history
  (id, tenant_id, reservation_id, from_status, to_status, actor_kind, created_at)
SELECT uuidv7(created_at - now()), tenant_id, id, NULL, 'confirmed', 'customer', created_at
FROM reservations
UNION ALL
SELECT uuidv7(ends_at - now()), tenant_id, id, 'confirmed', status, 'system', ends_at
FROM reservations WHERE status IN ('completed', 'no_show')
UNION ALL
SELECT uuidv7(cancelled_at - now()), tenant_id, id, 'confirmed', status, 'customer', cancelled_at
FROM reservations WHERE status = 'cancelled';

-- Nove em cada dez jogos pagos. O resto é o que aparece em pendências.
INSERT INTO payments
  (tenant_id, reservation_id, kind, method, amount_cents, paid_on, recorded_by, created_at)
SELECT r.tenant_id, r.id, 'payment', (ARRAY['pix', 'cash', 'credit_card'])[1 + floor(3 * random())::integer],
  r.total_cents, (r.starts_at AT TIME ZONE 'America/Sao_Paulo')::date, u.user_id, r.ends_at
FROM reservations r
JOIN LATERAL (SELECT user_id FROM tenant_users m WHERE m.tenant_id = r.tenant_id LIMIT 1) u ON true
WHERE r.status = 'completed' AND random() < 0.9;

-- Avisos dos últimos 180 dias. Duas pessoas leem o painel, e a terceira nunca abriu os avisos.
-- Os lembretes já constam como enviados, para não saírem todos durante as medições.
INSERT INTO notifications (id, tenant_id, event, channel, recipient, user_id, reservation_id,
  status, dedupe_key, sent_at, read_at, created_at)
SELECT uuidv7(r.created_at - now()), r.tenant_id, 'confirmed', 'panel', 'staff', m.user_id, r.id,
  'sent', r.id || ':panel:' || m.user_id, r.created_at,
  CASE WHEN m.position < 3 AND r.created_at < now() - interval '1 day' THEN r.created_at END,
  r.created_at
FROM reservations r
JOIN (SELECT *, row_number() OVER (PARTITION BY tenant_id ORDER BY id) AS position
      FROM tenant_users) m ON m.tenant_id = r.tenant_id
WHERE r.source = 'online' AND r.created_at > now() - interval '180 days';
INSERT INTO notifications (id, tenant_id, event, channel, recipient, reservation_id, status,
  dedupe_key, sent_at, created_at)
SELECT uuidv7(r.created_at - now()), r.tenant_id, e.event, 'email', 'customer', r.id, 'sent',
  CASE e.event WHEN 'reminder'
    THEN 'reminder:' || r.id || ':' || extract(epoch FROM r.starts_at)::bigint
    ELSE r.id || ':customer' END, r.created_at, r.created_at
FROM reservations r JOIN customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
CROSS JOIN (VALUES ('confirmed'), ('reminder')) e (event)
WHERE c.email IS NOT NULL AND r.created_at > now() - interval '180 days'
  AND (e.event = 'confirmed' OR r.starts_at < now() + interval '1 day');
INSERT INTO outbox_events (id, tenant_id, type, payload, status, attempts, available_at,
  created_at, updated_at)
SELECT uuidv7(r.created_at - now()), r.tenant_id, 'reservation.changed', '{}', 'done', 1,
  r.created_at, r.created_at, r.created_at
FROM reservations r WHERE r.created_at > now() - interval '7 days';

INSERT INTO audit_logs (tenant_id, actor_kind, actor_user_id, action, entity_type, entity_id,
  changes, created_at)
SELECT r.tenant_id, 'staff', r.recorded_by, 'payment.recorded', 'payment', r.reservation_id,
  '{"amount_cents": 12000}', r.created_at
FROM payments r WHERE r.created_at > now() - interval '60 days';
