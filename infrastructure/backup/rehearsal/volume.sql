-- Dados fictícios em volume: clientes, reservas, histórico, pagamentos e alocações.
SELECT setseed(0.5);
INSERT INTO tenant_modalities (tenant_id, name, icon, position) SELECT id, 'Ensaio', 'ball', 99 FROM tenants;
INSERT INTO courts (tenant_id, name, base_price_cents, position)
SELECT t.id, 'Ensaio ' || n, 12000, n FROM tenants t, generate_series(1, 5) n;
INSERT INTO customers (tenant_id, name, phone, email, notes)
SELECT t.id, 'Cliente de Ensaio ' || n, '+55119' || lpad(n::text, 8, '0'),
  'ensaio' || n || '@example.com', 'Anotação fictícia ' || md5(n::text)
FROM tenants t, generate_series(1, 20000) n;

CREATE TEMP TABLE people AS
SELECT tenant_id, id, row_number() OVER (PARTITION BY tenant_id ORDER BY id) - 1 AS n FROM customers;
CREATE INDEX ON people (tenant_id, n);
CREATE TEMP TABLE slots AS
SELECT c.tenant_id, c.id AS court_id, m.id AS modality_id,
  date_trunc('day', now()) + make_interval(days => d, hours => h) AS starts_at,
  row_number() OVER (PARTITION BY c.tenant_id ORDER BY d, h, c.id) AS n
FROM courts c JOIN tenant_modalities m ON m.tenant_id = c.tenant_id AND m.name = 'Ensaio',
  generate_series(-700, 100) d, generate_series(8, 21) h;

INSERT INTO reservations (tenant_id, code, court_id, modality_id, customer_id, starts_at, ends_at,
  status, source, total_cents, price_breakdown, policy_snapshot, customer_notes, internal_notes)
SELECT s.tenant_id, upper(lpad(to_hex(s.n), 6, '0')), s.court_id, s.modality_id, p.id, s.starts_at,
  s.starts_at + interval '1 hour', CASE WHEN s.starts_at < now() - interval '1 hour' THEN 'completed' ELSE 'confirmed' END,
  'staff', 12000, '[{"label": "Ensaio", "cents": 12000}]', '{"cancel_hours": 24}',
  'Recado fictício ' || md5(s.n::text), 'Nota fictícia ' || md5('i' || s.n)
FROM slots s JOIN people p ON p.tenant_id = s.tenant_id AND p.n = s.n % 20000;
INSERT INTO reservation_status_history (tenant_id, reservation_id, to_status, actor_kind, reason)
SELECT tenant_id, id, status, 'system', 'Motivo fictício' FROM reservations;
INSERT INTO payments (tenant_id, reservation_id, kind, method, amount_cents, paid_on, recorded_by)
SELECT tenant_id, id, 'payment', 'pix', total_cents, starts_at::date, (SELECT min(id::text)::uuid FROM users)
FROM reservations WHERE status = 'completed';
INSERT INTO court_allocations (tenant_id, court_id, reservation_id, period)
SELECT tenant_id, court_id, id, tstzrange(starts_at, ends_at) FROM reservations WHERE ends_at > now() - interval '30 days';
ANALYZE;
