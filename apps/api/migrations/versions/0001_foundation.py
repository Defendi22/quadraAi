"""Fundação: identidade, tenants, planos, funções, domínios, auditoria e outbox."""

from alembic import op

from quadraai.core.rls import TENANT, USER, protect_tenant_table

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

TIMESTAMPS = (
    "created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()"
)

TABLES = f"""
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) <= 254),
  password_hash text,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  email_verified_at timestamptz,
  last_login_at timestamptz,
  {TIMESTAMPS}
);

CREATE TABLE platform_admins (
  user_id uuid PRIMARY KEY REFERENCES users (id),
  totp_secret_encrypted text NOT NULL,
  -- Impede reusar o mesmo código dentro da janela de validade.
  totp_last_step bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  {TIMESTAMPS}
);

CREATE TABLE auth_sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users (id),
  -- Todas as trocas de um mesmo login compartilham a família.
  family_id uuid NOT NULL,
  refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  rotated_at timestamptz,
  revoked_at timestamptz,
  mfa_verified_at timestamptz,
  user_agent text,
  ip inet,
  {TIMESTAMPS}
);
CREATE INDEX auth_sessions_family ON auth_sessions (family_id);
CREATE INDEX auth_sessions_user ON auth_sessions (user_id);

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  -- Nulo até a validação de mercado (PLAN.md, Q9).
  price_cents integer CHECK (price_cents >= 0),
  is_active boolean NOT NULL DEFAULT true,
  position smallint NOT NULL DEFAULT 0,
  {TIMESTAMPS}
);

CREATE TABLE modules (
  key text PRIMARY KEY,
  name text NOT NULL,
  is_core boolean NOT NULL DEFAULT false,
  depends_on text REFERENCES modules (key)
);

CREATE TABLE plan_modules (
  plan_id uuid NOT NULL REFERENCES plans (id),
  module_key text NOT NULL REFERENCES modules (key),
  PRIMARY KEY (plan_id, module_key)
);

CREATE TABLE plan_limits (
  plan_id uuid NOT NULL REFERENCES plans (id),
  limit_key text NOT NULL,
  -- Nulo significa sem limite.
  limit_value integer CHECK (limit_value >= 0),
  PRIMARY KEY (plan_id, limit_key)
);

CREATE TABLE permissions (
  key text PRIMARY KEY,
  description text NOT NULL,
  area text NOT NULL
);

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{{1,38}})[a-z0-9]$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  legal_name text,
  document text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'cancelled')),
  timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  published_at timestamptz,
  config_version bigint NOT NULL DEFAULT 1,
  {TIMESTAMPS}
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  plan_id uuid NOT NULL REFERENCES plans (id),
  status text NOT NULL
    CHECK (status IN ('trialing', 'active', 'past_due', 'suspended', 'cancelled')),
  contracted_price_cents integer CHECK (contracted_price_cents >= 0),
  current_period_start date NOT NULL DEFAULT current_date,
  current_period_end date,
  trial_ends_at timestamptz,
  cancelled_at timestamptz,
  {TIMESTAMPS}
);
CREATE UNIQUE INDEX subscriptions_one_current ON subscriptions (tenant_id)
  WHERE status <> 'cancelled';

CREATE TABLE tenant_features (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  module_key text REFERENCES modules (key),
  limit_key text,
  effect text CHECK (effect IN ('grant', 'deny')),
  limit_value integer CHECK (limit_value >= 0),
  expires_at timestamptz,
  reason text NOT NULL,
  created_by uuid NOT NULL REFERENCES users (id),
  {TIMESTAMPS},
  CHECK (num_nonnulls(module_key, limit_key) = 1),
  CHECK ((module_key IS NULL) = (effect IS NULL)),
  UNIQUE (tenant_id, module_key),
  UNIQUE (tenant_id, limit_key)
);

CREATE TABLE tenant_modules (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  module_key text NOT NULL REFERENCES modules (key),
  enabled boolean NOT NULL,
  updated_by uuid REFERENCES users (id),
  {TIMESTAMPS},
  PRIMARY KEY (tenant_id, module_key)
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  key text,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  is_locked boolean NOT NULL DEFAULT false,
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, name)
);

CREATE TABLE role_permissions (
  tenant_id uuid NOT NULL,
  role_id uuid NOT NULL,
  permission_key text NOT NULL REFERENCES permissions (key),
  PRIMARY KEY (tenant_id, role_id, permission_key),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE tenant_users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  user_id uuid NOT NULL REFERENCES users (id),
  role_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  -- A FK ignora o RLS, então precisa incluir o tenant.
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);
CREATE INDEX tenant_users_user ON tenant_users (user_id);

CREATE TABLE user_tokens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  purpose text NOT NULL CHECK (purpose IN ('invitation', 'password_reset')),
  token_hash text NOT NULL UNIQUE,
  tenant_id uuid REFERENCES tenants (id),
  user_id uuid REFERENCES users (id),
  role_id uuid,
  email text NOT NULL CHECK (email = lower(email)),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  {TIMESTAMPS},
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id),
  CHECK (
    (purpose = 'invitation' AND tenant_id IS NOT NULL AND role_id IS NOT NULL)
    OR (purpose = 'password_reset' AND user_id IS NOT NULL AND tenant_id IS NULL)
  )
);
CREATE UNIQUE INDEX user_tokens_open_invitation ON user_tokens (tenant_id, email)
  WHERE purpose = 'invitation' AND used_at IS NULL;

CREATE TABLE tenant_domains (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  hostname text NOT NULL CHECK (hostname = lower(hostname) AND hostname !~ '[:/ ]'),
  kind text NOT NULL CHECK (kind IN ('platform', 'custom')),
  status text NOT NULL CHECK (status IN (
    'pending_verification', 'verified', 'provisioning', 'active', 'degraded', 'failed', 'disabled'
  )),
  is_primary boolean NOT NULL DEFAULT false,
  verification_token text,
  verified_at timestamptz,
  last_checked_at timestamptz,
  last_error text,
  {TIMESTAMPS},
  UNIQUE (tenant_id, hostname)
);
CREATE UNIQUE INDEX tenant_domains_active_hostname ON tenant_domains (hostname)
  WHERE status IN ('active', 'degraded');
CREATE UNIQUE INDEX tenant_domains_one_primary ON tenant_domains (tenant_id) WHERE is_primary;

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid REFERENCES tenants (id),
  actor_kind text NOT NULL CHECK (actor_kind IN ('staff', 'platform', 'customer', 'system')),
  actor_user_id uuid REFERENCES users (id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  changes jsonb NOT NULL DEFAULT '{{}}',
  ip inet,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_recent ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_entity ON audit_logs (tenant_id, entity_type, entity_id);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid REFERENCES tenants (id),
  type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'dead')),
  attempts smallint NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  {TIMESTAMPS}
);
CREATE INDEX outbox_events_pending ON outbox_events (available_at) WHERE status = 'pending';

CREATE TABLE rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX rate_limits_expiry ON rate_limits (expires_at);
"""

SECURITY = [
    # Usuários: cada um vê a si mesmo e a quem compartilha o tenant do contexto.
    # O privilégio por coluna mantém password_hash fora de qualquer SELECT da API.
    "ALTER TABLE users ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY own_user ON users TO app_api USING (id = {USER}) WITH CHECK (id = {USER})",
    f"""CREATE POLICY same_tenant ON users FOR SELECT TO app_api, app_worker USING (EXISTS (
          SELECT 1 FROM tenant_users m WHERE m.user_id = users.id AND m.tenant_id = {TENANT}))""",
    "GRANT SELECT (id, email, name, status, email_verified_at, last_login_at, created_at, updated_at)"
    " ON users TO app_api, app_worker",
    "GRANT INSERT, UPDATE (name, password_hash, email_verified_at, last_login_at, updated_at)"
    " ON users TO app_api",
    "CREATE POLICY platform_read ON users FOR SELECT TO app_platform USING (true)",
    "GRANT SELECT (id, email, name, status, last_login_at, created_at, updated_at)"
    " ON users TO app_platform",
    # Super Admin: criado só pela linha de comando, com o papel dono.
    "ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY own_admin ON platform_admins TO app_api USING (user_id = {USER})",
    "GRANT SELECT, UPDATE (totp_last_step, updated_at) ON platform_admins TO app_api",
    # Sessões.
    "ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY own_sessions ON auth_sessions TO app_api"
    f" USING (user_id = {USER}) WITH CHECK (user_id = {USER})",
    "GRANT SELECT, INSERT, UPDATE ON auth_sessions TO app_api",
    # Catálogos: leitura para todos e escrita só pelo console.
    *[
        statement
        for table in ("plans", "modules", "plan_modules", "plan_limits", "permissions")
        for statement in (
            f"GRANT SELECT ON {table} TO app_api, app_worker, app_platform",
            *(
                [f"GRANT INSERT, UPDATE, DELETE ON {table} TO app_platform"]
                if table.startswith("plan")
                else []
            ),
        )
    ],
    # Tenants: status e plano só mudam pelo console.
    "ALTER TABLE tenants ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY tenant_isolation ON tenants TO app_api, app_worker"
    f" USING (id = {TENANT}) WITH CHECK (id = {TENANT})",
    f"""CREATE POLICY member_read ON tenants FOR SELECT TO app_api USING (EXISTS (
          SELECT 1 FROM tenant_users m
          WHERE m.tenant_id = tenants.id AND m.user_id = {USER} AND m.status = 'active'))""",
    "CREATE POLICY platform_all ON tenants TO app_platform USING (true) WITH CHECK (true)",
    "GRANT SELECT, UPDATE (name, slug, legal_name, document, published_at, config_version,"
    " timezone, updated_at) ON tenants TO app_api",
    "GRANT SELECT ON tenants TO app_worker",
    "GRANT SELECT, INSERT, UPDATE ON tenants TO app_platform",
    # Dados comerciais: o tenant lê e a plataforma escreve.
    *[
        statement
        for table in ("subscriptions", "tenant_features")
        for statement in (
            *protect_tenant_table(table, api="SELECT"),
            f"CREATE POLICY platform_all ON {table} TO app_platform USING (true) WITH CHECK (true)",
            f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO app_platform",
        )
    ],
    # Configuração e acesso.
    *protect_tenant_table("tenant_modules", platform="SELECT, INSERT"),
    *protect_tenant_table("roles", platform="SELECT, INSERT"),
    *protect_tenant_table("role_permissions", platform="SELECT, INSERT"),
    *protect_tenant_table("tenant_users", api="SELECT, INSERT, UPDATE", platform="SELECT"),
    f"CREATE POLICY own_memberships ON tenant_users FOR SELECT TO app_api USING (user_id = {USER})",
    *protect_tenant_table("user_tokens", platform="SELECT, INSERT, UPDATE"),
    f"CREATE POLICY own_tokens ON user_tokens TO app_api"
    f" USING (user_id = {USER} AND tenant_id IS NULL)"
    f" WITH CHECK (user_id = {USER} AND tenant_id IS NULL)",
    # Domínios.
    *protect_tenant_table("tenant_domains"),
    "CREATE POLICY platform_all ON tenant_domains TO app_platform USING (true) WITH CHECK (true)",
    "GRANT SELECT, INSERT, UPDATE ON tenant_domains TO app_platform",
    # Auditoria: só inserção e leitura. tenant_id nulo é evento global, invisível ao tenant.
    "ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY tenant_isolation ON audit_logs FOR SELECT TO app_api, app_worker"
    f" USING (tenant_id = {TENANT})",
    f"CREATE POLICY tenant_append ON audit_logs FOR INSERT TO app_api, app_worker"
    f" WITH CHECK (tenant_id IS NOT DISTINCT FROM {TENANT} OR tenant_id IS NULL)",
    "CREATE POLICY platform_read ON audit_logs FOR SELECT TO app_platform USING (true)",
    "CREATE POLICY platform_append ON audit_logs FOR INSERT TO app_platform WITH CHECK (true)",
    "GRANT SELECT, INSERT ON audit_logs TO app_api, app_worker, app_platform",
    # Outbox: a API só publica. O worker processa eventos de todos os tenants.
    "ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY tenant_isolation ON outbox_events FOR INSERT TO app_api, app_platform"
    f" WITH CHECK (tenant_id IS NOT DISTINCT FROM {TENANT} OR tenant_id IS NULL)",
    "CREATE POLICY worker_all ON outbox_events TO app_worker USING (true) WITH CHECK (true)",
    "GRANT INSERT ON outbox_events TO app_api, app_platform",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON outbox_events TO app_worker",
    # Limite de tentativas: guarda só hashes.
    "GRANT SELECT, INSERT, UPDATE ON rate_limits TO app_api",
    "GRANT SELECT, DELETE ON rate_limits TO app_worker",
]

# Consultas que precisam acontecer antes de existir contexto. Devolvem o mínimo.
FUNCTIONS = [
    """
    CREATE FUNCTION resolve_tenant(p_hostname text)
    RETURNS TABLE (tenant_id uuid, status text, primary_hostname text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT t.id, t.status, p.hostname
      FROM public.tenant_domains d
      JOIN public.tenants t ON t.id = d.tenant_id
      LEFT JOIN public.tenant_domains p
        ON p.tenant_id = t.id AND p.is_primary AND p.status IN ('active', 'degraded')
      WHERE d.hostname = p_hostname AND d.status IN ('active', 'degraded')
    $$
    """,
    """
    CREATE FUNCTION auth_find_user(p_email text)
    RETURNS TABLE (id uuid, password_hash text, status text, is_platform_admin boolean)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT u.id, u.password_hash, u.status,
             EXISTS (SELECT 1 FROM public.platform_admins a
                     WHERE a.user_id = u.id AND a.status = 'active')
      FROM public.users u WHERE u.email = p_email
    $$
    """,
    """
    CREATE FUNCTION auth_find_session(p_hash text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT s.user_id FROM public.auth_sessions s WHERE s.refresh_token_hash = p_hash
    $$
    """,
    """
    CREATE FUNCTION auth_find_token(p_hash text, p_purpose text)
    RETURNS TABLE (id uuid, tenant_id uuid, user_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT k.id, k.tenant_id, k.user_id FROM public.user_tokens k
      WHERE k.token_hash = p_hash AND k.purpose = p_purpose
    $$
    """,
]


def upgrade() -> None:
    op.execute(TABLES)
    for statement in SECURITY:
        op.execute(statement)
    for function in FUNCTIONS:
        op.execute(function)
    for signature in (
        "resolve_tenant(text)",
        "auth_find_user(text)",
        "auth_find_session(text)",
        "auth_find_token(text, text)",
    ):
        op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO app_api")


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
