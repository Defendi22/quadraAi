-- Confere um banco restaurado. Cada linha é OK ou FALHA. Não altera dados.
\set QUIET on
\pset tuples_only on
\pset format unaligned
\pset fieldsep ' | '

CREATE TEMP TABLE checks (position serial, name text, passed boolean, detail text);

INSERT INTO checks (name, passed, detail)
SELECT 'versão do esquema', CASE WHEN :'expected' = '' THEN version_num IS NOT NULL
  ELSE version_num = :'expected' END, version_num || COALESCE(' (esperada ' || NULLIF(:'expected', '') || ')', '')
FROM (SELECT max(version_num) AS version_num FROM alembic_version) v;

INSERT INTO checks (name, passed, detail)
SELECT 'há arenas e usuários', t > 0 AND u > 0, t || ' arenas, ' || u || ' usuários'
FROM (SELECT (SELECT count(*) FROM tenants) AS t, (SELECT count(*) FROM users) AS u) n;

-- Toda tabela com tenant_id, e as que guardam pessoas ou a própria arena.
CREATE TEMP TABLE protected AS
SELECT c.oid, c.relname, c.relrowsecurity, c.relowner,
  EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) AS has_policy
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND (c.relname IN ('tenants', 'users', 'platform_admins', 'auth_sessions') OR EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped));

INSERT INTO checks (name, passed, detail)
SELECT 'RLS ligada, com política', count(*) > 0 AND bool_and(relrowsecurity AND has_policy),
  count(*) || ' tabelas' || COALESCE(
    '. Sem proteção: ' || string_agg(relname, ', ') FILTER (WHERE NOT (relrowsecurity AND has_policy)), '')
FROM protected;

INSERT INTO checks (name, passed, detail)
SELECT 'papéis não passam pela RLS',
  count(*) = 4 AND NOT bool_or(rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb
    OR NOT rolcanlogin OR rolpassword IS NULL)
  AND NOT EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname LIKE 'app\_%')
  -- O dono de uma tabela ignora a RLS dela.
  AND NOT EXISTS (
    SELECT 1 FROM protected p JOIN pg_roles r ON r.oid = p.relowner
    WHERE r.rolname IN ('app_api', 'app_worker', 'app_platform')),
  string_agg(rolname, ', ' ORDER BY rolname)
FROM pg_authid WHERE rolname IN ('app_owner', 'app_api', 'app_worker', 'app_platform');

-- Na prática: como app_api, sem arena nada aparece, e com uma arena só aparecem as linhas dela.
DO $$
DECLARE
  target record; busiest uuid; visible bigint; expected bigint; leaks text := ''; tested integer := 0;
BEGIN
  SELECT tenant_id INTO busiest FROM customers GROUP BY tenant_id ORDER BY count(*) DESC LIMIT 1;
  busiest := COALESCE(busiest, (SELECT min(id::text)::uuid FROM tenants));
  FOR target IN
    SELECT p.relname FROM protected p WHERE has_table_privilege('app_api', p.oid, 'SELECT')
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = p.oid AND a.attname = 'tenant_id')
  LOOP
    tested := tested + 1;
    EXECUTE format('SELECT count(*) FROM %I WHERE tenant_id = $1', target.relname) INTO expected USING busiest;
    SET LOCAL ROLE app_api;
    PERFORM set_config('app.user_id', '', true), set_config('app.tenant_id', '', true);
    EXECUTE format('SELECT count(*) FROM %I', target.relname) INTO visible;
    IF visible > 0 THEN leaks := leaks || ' ' || target.relname || ' (sem arena)'; END IF;
    PERFORM set_config('app.tenant_id', busiest::text, true);
    EXECUTE format('SELECT count(*) FROM %I', target.relname) INTO visible;
    IF visible <> expected THEN leaks := leaks || ' ' || target.relname || ' (com arena)'; END IF;
    RESET ROLE;
  END LOOP;
  INSERT INTO checks (name, passed, detail) VALUES ('isolamento entre arenas', leaks = '' AND tested > 0,
    tested || ' tabelas lidas como app_api' || CASE WHEN leaks = '' THEN '' ELSE '. Vazou:' || leaks END);
END $$;

INSERT INTO checks (name, passed, detail)
SELECT 'reservas batem com alocações', n = 0, n || ' divergências'
FROM (SELECT count_allocation_mismatches() AS n) m;

INSERT INTO checks (name, passed, detail)
SELECT 'anonimizados sem dados pessoais', count(*) = 0, count(*) || ' com sobras'
FROM customers c WHERE c.anonymized_at IS NOT NULL AND (c.name <> 'Cliente anonimizado' OR EXISTS (
  SELECT 1 FROM reservations r WHERE r.tenant_id = c.tenant_id AND r.customer_id = c.id
    AND num_nonnulls(r.customer_notes, r.internal_notes, r.cancel_reason) > 0));

-- Índice de texto montado com outra versão do sistema devolve resultado errado sem avisar.
INSERT INTO checks (name, passed, detail)
SELECT 'índices válidos e ordenação do sistema igual',
  NOT EXISTS (SELECT 1 FROM pg_index WHERE NOT indisvalid)
  AND datcollversion IS NOT DISTINCT FROM pg_database_collation_actual_version(oid),
  COALESCE(datcollversion, 'sem versão')
FROM pg_database WHERE datname = current_database();

SELECT CASE WHEN passed THEN 'OK' ELSE 'FALHA' END, name, detail FROM checks ORDER BY position;

\echo
\echo 'Linhas por tabela:'
SELECT relname, (xpath('/row/n/text()', query_to_xml(
  format('SELECT count(*) AS n FROM %I', relname), false, true, '')))[1]
FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname;
\echo
SELECT 'Última reserva criada', max(created_at) FROM reservations;
SELECT 'Tamanho do banco', pg_size_pretty(pg_database_size(current_database()));
