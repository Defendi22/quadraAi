"""Configuração do tenant: dados, identidade, mídia, catálogos, quadras, horários, regras,
preços, seções da página e pagamentos (PLAN.md, seções 13.5, 13.6 e 13.8)."""

import sqlalchemy as sa
from alembic import op

from quadraai.core.rls import protect_tenant_table

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

TIMESTAMPS = (
    "created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()"
)
VERSION = "version integer NOT NULL DEFAULT 1"
HEX = "~ '^#[0-9a-f]{6}$'"
# Faixa do dia: passa da meia-noite quando close_minute é maior que 1440.
MINUTES = "CHECK (open_minute BETWEEN 0 AND 1439), CHECK (close_minute > open_minute AND close_minute <= 2880)"

TABLES = f"""
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE modules ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE roles ADD COLUMN {VERSION};

CREATE TABLE media_assets (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  -- Prefixo no armazenamento, sempre tenants/<tenant>/<id>.
  storage_key text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('photo', 'logo', 'favicon')),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  width integer,
  height integer,
  alt_text text NOT NULL DEFAULT '' CHECK (length(alt_text) <= 200),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'ready', 'rejected')),
  rejection_reason text,
  variants jsonb NOT NULL DEFAULT '[]',
  created_by uuid REFERENCES users (id),
  {TIMESTAMPS},
  UNIQUE (tenant_id, id)
);

CREATE TABLE tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  description text,
  phone text,
  whatsapp text,
  email text,
  address_line text,
  district text,
  city text,
  state text CHECK (state ~ '^[A-Z]{{2}}$'),
  postal_code text CHECK (postal_code ~ '^[0-9]{{8}}$'),
  latitude numeric(9, 6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9, 6) CHECK (longitude BETWEEN -180 AND 180),
  social_links jsonb NOT NULL DEFAULT '{{}}',
  seo_title text,
  seo_description text,
  seo_image_id uuid,
  {VERSION},
  {TIMESTAMPS},
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  FOREIGN KEY (tenant_id, seo_image_id) REFERENCES media_assets (tenant_id, id)
);

CREATE TABLE tenant_branding (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  logo_media_id uuid,
  favicon_media_id uuid,
  primary_color text NOT NULL CHECK (primary_color {HEX}),
  secondary_color text NOT NULL CHECK (secondary_color {HEX}),
  font_key text NOT NULL,
  template_key text NOT NULL,
  {VERSION},
  {TIMESTAMPS},
  FOREIGN KEY (tenant_id, logo_media_id) REFERENCES media_assets (tenant_id, id),
  FOREIGN KEY (tenant_id, favicon_media_id) REFERENCES media_assets (tenant_id, id)
);

CREATE TABLE tenant_landing_sections (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  type text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  position integer NOT NULL,
  variant text NOT NULL DEFAULT 'default',
  content jsonb NOT NULL DEFAULT '{{}}' CHECK (octet_length(content::text) <= 65536),
  content_version smallint NOT NULL DEFAULT 1,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, type),
  UNIQUE (tenant_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- Repete as imagens citadas em content, para o banco impedir que uma imagem em uso seja apagada.
CREATE TABLE tenant_landing_section_media (
  tenant_id uuid NOT NULL,
  section_id uuid NOT NULL,
  media_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, section_id, media_id),
  FOREIGN KEY (tenant_id, section_id) REFERENCES tenant_landing_sections (tenant_id, id),
  FOREIGN KEY (tenant_id, media_id) REFERENCES media_assets (tenant_id, id)
);

CREATE TABLE modality_catalog (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9-]{{2,40}}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  icon text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  {TIMESTAMPS}
);
CREATE TABLE facility_catalog (LIKE modality_catalog INCLUDING ALL);

CREATE TABLE tenant_modalities (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  catalog_id uuid REFERENCES modality_catalog (id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  description text,
  icon text NOT NULL,
  media_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  position integer NOT NULL,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, media_id) REFERENCES media_assets (tenant_id, id)
);
CREATE UNIQUE INDEX tenant_modalities_name ON tenant_modalities (tenant_id, lower(name));

CREATE TABLE tenant_facilities (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  catalog_id uuid REFERENCES facility_catalog (id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  description text,
  icon text NOT NULL,
  show_on_landing boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  position integer NOT NULL,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX tenant_facilities_name ON tenant_facilities (tenant_id, lower(name));

CREATE TABLE tenant_services (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  description text,
  kind text NOT NULL CHECK (kind IN ('class', 'rental', 'event', 'tournament', 'package', 'other')),
  price_mode text NOT NULL CHECK (price_mode IN ('fixed', 'from', 'on_request', 'free')),
  price_cents integer CHECK (price_cents >= 0),
  availability jsonb NOT NULL DEFAULT '{{}}',
  cta_action text NOT NULL CHECK (cta_action IN ('whatsapp', 'contact')),
  is_active boolean NOT NULL DEFAULT true,
  position integer NOT NULL,
  archived_at timestamptz,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  CHECK ((price_mode IN ('fixed', 'from')) = (price_cents IS NOT NULL))
);
CREATE INDEX tenant_services_list ON tenant_services (tenant_id, position);

CREATE TABLE tenant_service_media (
  tenant_id uuid NOT NULL,
  service_id uuid NOT NULL,
  media_id uuid NOT NULL,
  position smallint NOT NULL,
  PRIMARY KEY (tenant_id, service_id, media_id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES tenant_services (tenant_id, id),
  FOREIGN KEY (tenant_id, media_id) REFERENCES media_assets (tenant_id, id)
);

CREATE TABLE courts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  description text,
  capacity smallint CHECK (capacity > 0),
  base_price_cents integer NOT NULL DEFAULT 0 CHECK (base_price_cents >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance')),
  is_covered boolean NOT NULL DEFAULT false,
  has_lighting boolean NOT NULL DEFAULT false,
  features text[] NOT NULL DEFAULT '{{}}',
  position integer NOT NULL,
  archived_at timestamptz,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX courts_name ON courts (tenant_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE court_modalities (
  tenant_id uuid NOT NULL,
  court_id uuid NOT NULL,
  modality_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, court_id, modality_id),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  FOREIGN KEY (tenant_id, modality_id) REFERENCES tenant_modalities (tenant_id, id)
);
CREATE INDEX court_modalities_modality ON court_modalities (tenant_id, modality_id);

CREATE TABLE court_media (
  tenant_id uuid NOT NULL,
  court_id uuid NOT NULL,
  media_id uuid NOT NULL,
  position smallint NOT NULL,
  PRIMARY KEY (tenant_id, court_id, media_id),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  FOREIGN KEY (tenant_id, media_id) REFERENCES media_assets (tenant_id, id)
);

-- A existência de uma linha com court_id é o que faz a quadra ter semana própria.
CREATE TABLE operating_schedules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  court_id uuid,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, court_id),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id)
);
CREATE TABLE operating_hours (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  -- 0 é domingo.
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  open_minute smallint NOT NULL,
  close_minute smallint NOT NULL,
  {MINUTES},
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES operating_schedules (tenant_id, id)
    ON DELETE CASCADE,
  EXCLUDE USING gist (
    schedule_id WITH =, weekday WITH =, int4range(open_minute, close_minute) WITH &&
  )
);

CREATE TABLE special_dates (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  court_id uuid,
  date date NOT NULL,
  is_closed boolean NOT NULL,
  label text CHECK (length(label) <= 80),
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, court_id, date),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id)
);
CREATE TABLE special_date_hours (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  special_date_id uuid NOT NULL,
  open_minute smallint NOT NULL,
  close_minute smallint NOT NULL,
  {MINUTES},
  FOREIGN KEY (tenant_id, special_date_id) REFERENCES special_dates (tenant_id, id)
    ON DELETE CASCADE,
  EXCLUDE USING gist (special_date_id WITH =, int4range(open_minute, close_minute) WITH &&)
);

CREATE TABLE booking_rules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  court_id uuid,
  min_duration_minutes smallint CHECK (min_duration_minutes > 0),
  max_duration_minutes smallint CHECK (max_duration_minutes > 0),
  duration_step_minutes smallint CHECK (duration_step_minutes > 0),
  start_step_minutes smallint CHECK (start_step_minutes > 0),
  buffer_minutes smallint CHECK (buffer_minutes >= 0),
  late_tolerance_minutes smallint CHECK (late_tolerance_minutes >= 0),
  min_advance_minutes integer CHECK (min_advance_minutes >= 0),
  max_advance_days smallint CHECK (max_advance_days > 0),
  requires_approval boolean,
  approval_timeout_minutes integer CHECK (approval_timeout_minutes > 0),
  cancel_until_minutes integer CHECK (cancel_until_minutes >= 0),
  reschedule_until_minutes integer CHECK (reschedule_until_minutes >= 0),
  max_reschedules smallint CHECK (max_reschedules >= 0),
  max_open_per_customer smallint CHECK (max_open_per_customer > 0),
  {VERSION},
  {TIMESTAMPS},
  UNIQUE NULLS NOT DISTINCT (tenant_id, court_id),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  -- Na linha padrão nada pode faltar: é dela que as quadras herdam.
  CHECK (court_id IS NOT NULL OR num_nulls(
    min_duration_minutes, max_duration_minutes, duration_step_minutes, start_step_minutes,
    buffer_minutes, late_tolerance_minutes, min_advance_minutes, max_advance_days,
    requires_approval, approval_timeout_minutes, cancel_until_minutes, reschedule_until_minutes,
    max_reschedules, max_open_per_customer) = 0)
);

CREATE TABLE pricing_rules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  court_id uuid,
  modality_id uuid,
  weekdays smallint[] NOT NULL
    CHECK (cardinality(weekdays) > 0 AND weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute smallint NOT NULL CHECK (end_minute > start_minute AND end_minute <= 2880),
  -- Por hora.
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  valid_from date,
  valid_until date,
  priority smallint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  {VERSION},
  {TIMESTAMPS},
  UNIQUE (tenant_id, id),
  CHECK (valid_until >= valid_from),
  FOREIGN KEY (tenant_id, court_id) REFERENCES courts (tenant_id, id),
  FOREIGN KEY (tenant_id, modality_id) REFERENCES tenant_modalities (tenant_id, id)
);
CREATE INDEX pricing_rules_active ON pricing_rules (tenant_id, is_active);

CREATE TABLE tenant_payment_methods (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  method text NOT NULL CHECK (method IN ('pix', 'cash', 'credit_card', 'debit_card')),
  channel text NOT NULL CHECK (channel IN ('on_site', 'online')),
  is_active boolean NOT NULL,
  instructions text CHECK (length(instructions) <= 300),
  position smallint NOT NULL,
  {TIMESTAMPS},
  UNIQUE (tenant_id, method, channel)
);

CREATE TABLE tenant_payment_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  policy text NOT NULL CHECK (policy IN ('on_site', 'deposit', 'full')),
  deposit_type text CHECK (deposit_type IN ('percent', 'fixed')),
  deposit_value integer CHECK (deposit_value > 0),
  require_payment_to_confirm boolean NOT NULL DEFAULT false,
  payment_timeout_minutes integer NOT NULL DEFAULT 60 CHECK (payment_timeout_minutes > 0),
  pix_key text,
  pix_key_type text CHECK (pix_key_type IN ('cpf', 'cnpj', 'email', 'phone', 'random')),
  pix_holder_name text,
  {VERSION},
  {TIMESTAMPS},
  CHECK ((policy = 'deposit') = (deposit_type IS NOT NULL AND deposit_value IS NOT NULL)),
  CHECK (num_nonnulls(deposit_type, deposit_value) IN (0, 2)),
  CHECK (deposit_type IS DISTINCT FROM 'percent' OR deposit_value < 100),
  CHECK (num_nonnulls(pix_key, pix_key_type, pix_holder_name) IN (0, 3))
);
"""

# Uma linha por tenant, criada pelo console. A arena só altera.
SEEDED = (
    "tenant_settings",
    "tenant_branding",
    "tenant_landing_sections",
    "tenant_payment_settings",
)
SECURITY = [
    *[
        statement
        for table in SEEDED
        for statement in protect_tenant_table(
            table, api="SELECT, UPDATE", platform="SELECT, INSERT"
        )
    ],
    *[
        statement
        for table in (
            "operating_schedules",
            "operating_hours",
            "booking_rules",
            "tenant_payment_methods",
        )
        for statement in protect_tenant_table(table, platform="SELECT, INSERT")
    ],
    # Quadras, modalidades e serviços são desativados ou arquivados, nunca apagados.
    *[
        statement
        for table in ("courts", "tenant_modalities", "tenant_services")
        for statement in protect_tenant_table(table, api="SELECT, INSERT, UPDATE")
    ],
    *[
        statement
        for table in (
            "media_assets",
            "tenant_landing_section_media",
            "tenant_facilities",
            "tenant_service_media",
            "court_modalities",
            "court_media",
            "special_dates",
            "special_date_hours",
            "pricing_rules",
        )
        for statement in protect_tenant_table(table)
    ],
    *[
        statement
        for table in ("modality_catalog", "facility_catalog")
        for statement in (
            f"GRANT SELECT ON {table} TO app_api, app_worker, app_platform",
            f"GRANT INSERT, UPDATE ON {table} TO app_platform",
        )
    ],
]

MODALITIES = [
    ("beach-tennis", "Beach Tennis"),
    ("futevolei", "Futevôlei"),
    ("volei-de-praia", "Vôlei de Praia"),
    ("volei", "Vôlei"),
    ("futsal", "Futsal"),
    ("futebol-society", "Futebol Society"),
    ("futebol-de-campo", "Futebol de Campo"),
    ("padel", "Padel"),
    ("tenis", "Tênis"),
    ("pickleball", "Pickleball"),
    ("basquete", "Basquete"),
    ("handebol", "Handebol"),
    ("squash", "Squash"),
    ("badminton", "Badminton"),
    ("tenis-de-mesa", "Tênis de Mesa"),
]
FACILITIES = [
    ("vestiario", "Vestiário"),
    ("chuveiro", "Chuveiro quente"),
    ("estacionamento", "Estacionamento"),
    ("wifi", "Wi-Fi"),
    ("bar", "Bar"),
    ("lanchonete", "Lanchonete"),
    ("churrasqueira", "Churrasqueira"),
    ("salao-de-festas", "Salão de festas"),
    ("espaco-kids", "Espaço kids"),
    ("loja", "Loja esportiva"),
    ("aluguel-de-material", "Aluguel de material"),
    ("arquibancada", "Arquibancada"),
    ("acessibilidade", "Acesso para cadeirantes"),
    ("bicicletario", "Bicicletário"),
    ("aceita-pets", "Aceita pets"),
]
MODULES = {
    "online_booking": "Clientes reservam pela página da arena.",
    "recurring": "Mensalistas com o mesmo horário toda semana.",
    "staff": "Funções próprias, além dos modelos iniciais.",
    "finance": "Registro de pagamentos, sinais e pendências.",
    "online_payments": "Cobrança por PIX e cartão no momento da reserva.",
    "auto_notifications": "Confirmações e lembretes por e-mail.",
    "whatsapp": "Confirmações e lembretes pelo WhatsApp.",
    "custom_domain": "A página pública em um endereço da arena.",
    "advanced_reports": "Ocupação, receita e comparação entre períodos.",
    "lp_advanced": "Mais opções de layout para a página pública.",
    "memberships": "Planos mensais e pacotes de horas.",
    "events": "Divulgação e inscrição em eventos.",
    "championships": "Tabelas, inscrições e resultados.",
}

# Fotografia dos valores iniciais nesta data, para os tenants que já existem. Tenants novos usam
# quadraai.modules.settings.defaults, e um teste confere que os dois resultados são iguais.
BACKFILL = [
    "INSERT INTO tenant_settings (tenant_id) SELECT id FROM tenants",
    "INSERT INTO tenant_branding"
    " (tenant_id, primary_color, secondary_color, font_key, template_key)"
    " SELECT id, '#1f6f4a', '#d9f26b', 'ibm-plex-sans', 'classic' FROM tenants",
    """INSERT INTO tenant_landing_sections (tenant_id, type, position)
       SELECT t.id, s.type, s.position - 1 FROM tenants t CROSS JOIN unnest(ARRAY[
         'hero', 'about', 'modalities', 'courts', 'pricing', 'facilities', 'services', 'gallery',
         'testimonials', 'faq', 'location', 'contact'
       ]) WITH ORDINALITY AS s (type, position)""",
    "INSERT INTO operating_schedules (tenant_id) SELECT id FROM tenants",
    """INSERT INTO operating_hours (tenant_id, schedule_id, weekday, open_minute, close_minute)
       SELECT s.tenant_id, s.id, d, 480, 1320 FROM operating_schedules s
       CROSS JOIN generate_series(0, 6) d""",
    """INSERT INTO booking_rules (
         tenant_id, min_duration_minutes, max_duration_minutes, duration_step_minutes,
         start_step_minutes, buffer_minutes, late_tolerance_minutes, min_advance_minutes,
         max_advance_days, requires_approval, approval_timeout_minutes, cancel_until_minutes,
         reschedule_until_minutes, max_reschedules, max_open_per_customer)
       SELECT id, 60, 180, 30, 60, 0, 15, 60, 30, false, 720, 1440, 1440, 1, 3 FROM tenants""",
    """INSERT INTO tenant_payment_methods (tenant_id, method, channel, is_active, position)
       SELECT t.id, m.method, 'on_site', true, m.position - 1 FROM tenants t
       CROSS JOIN unnest(ARRAY['pix', 'cash', 'credit_card', 'debit_card'])
         WITH ORDINALITY AS m (method, position)""",
    "INSERT INTO tenant_payment_settings (tenant_id, policy) SELECT id, 'on_site' FROM tenants",
]


def upgrade() -> None:
    op.execute(TABLES)
    for statement in SECURITY:
        op.execute(statement)
    db = op.get_bind()
    for table, rows in (("modality_catalog", MODALITIES), ("facility_catalog", FACILITIES)):
        db.execute(
            sa.text(f"INSERT INTO {table} (key, name, icon) VALUES (:key, :name, :key)"),
            [{"key": key, "name": name} for key, name in rows],
        )
    db.execute(
        sa.text("UPDATE modules SET description = :description WHERE key = :key"),
        [{"key": key, "description": text} for key, text in MODULES.items()],
    )
    for statement in BACKFILL:
        op.execute(statement)


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
