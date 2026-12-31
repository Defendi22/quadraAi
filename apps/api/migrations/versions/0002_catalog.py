"""Catálogos iniciais: permissões, módulos, planos e limites.

Os limites são hipóteses (PLAN.md, seção 2.4). Nenhum preço foi definido.
"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

PERMISSIONS = [
    ("schedule.read", "Ver a agenda e o resumo do dia", "Agenda"),
    ("reservations.read", "Ver reservas", "Reservas"),
    ("reservations.write", "Criar, alterar e cancelar reservas", "Reservas"),
    ("reservations.approve", "Aprovar e recusar pedidos", "Reservas"),
    ("reservations.override_rules", "Reservar fora das regras de horário", "Reservas"),
    ("customers.read", "Ver clientes", "Clientes"),
    ("customers.write", "Cadastrar e alterar clientes", "Clientes"),
    ("customers.export", "Exportar clientes", "Clientes"),
    ("courts.manage", "Gerenciar quadras e preços", "Estabelecimento"),
    ("catalog.manage", "Gerenciar modalidades, serviços e estrutura", "Estabelecimento"),
    ("finance.read", "Ver o financeiro", "Financeiro"),
    ("payments.record", "Registrar pagamentos", "Financeiro"),
    ("payments.refund", "Registrar estornos", "Financeiro"),
    ("reports.read", "Ver relatórios", "Financeiro"),
    ("landing.manage", "Personalizar a página pública", "Página pública"),
    ("domains.manage", "Gerenciar domínios", "Página pública"),
    ("settings.manage", "Alterar configurações", "Administração"),
    ("modules.manage", "Ativar e desativar módulos", "Administração"),
    ("staff.manage", "Gerenciar funcionários", "Administração"),
    ("billing.manage", "Ver plano e assinatura", "Administração"),
    ("audit.read", "Ver o histórico de alterações", "Administração"),
]

MODULES = [
    ("online_booking", "Reservas online", True, None),
    ("recurring", "Horário fixo semanal", False, None),
    ("staff", "Funções personalizadas", False, None),
    ("finance", "Gestão financeira", False, None),
    ("online_payments", "Pagamentos online", False, "finance"),
    ("auto_notifications", "Notificações automáticas", False, None),
    ("whatsapp", "WhatsApp automático", False, None),
    ("custom_domain", "Domínio próprio", False, None),
    ("advanced_reports", "Relatórios avançados", False, None),
    ("lp_advanced", "Layouts avançados da página", False, None),
    ("memberships", "Planos mensais e pacotes", False, None),
    ("events", "Eventos", False, None),
    ("championships", "Campeonatos", False, None),
]

BASE = ["online_booking", "recurring", "finance", "auto_notifications"]
PROFESSIONAL = [*BASE, "staff", "online_payments", "whatsapp", "custom_domain", "lp_advanced"]
PREMIUM = [key for key, *_ in MODULES]

PLANS = [
    ("inicial", "Inicial", "Para arenas com até três quadras.", BASE, 3, 2),
    ("profissional", "Profissional", "Para arenas em crescimento.", PROFESSIONAL, 10, 10),
    ("premium", "Premium", "Todos os recursos, sem limite de quadras.", PREMIUM, None, None),
]


def upgrade() -> None:
    db = op.get_bind()
    db.execute(
        sa.text("INSERT INTO permissions (key, description, area) VALUES (:k, :d, :a)"),
        [{"k": k, "d": d, "a": a} for k, d, a in PERMISSIONS],
    )
    db.execute(
        sa.text("INSERT INTO modules (key, name, is_core, depends_on) VALUES (:k, :n, :c, :d)"),
        [{"k": k, "n": n, "c": c, "d": d} for k, n, c, d in MODULES],
    )
    for position, (code, name, description, modules, courts, staff) in enumerate(PLANS):
        plan_id = db.execute(
            sa.text(
                "INSERT INTO plans (code, name, description, position)"
                " VALUES (:code, :name, :description, :position) RETURNING id"
            ),
            {"code": code, "name": name, "description": description, "position": position},
        ).scalar_one()
        db.execute(
            sa.text("INSERT INTO plan_modules (plan_id, module_key) VALUES (:p, :m)"),
            [{"p": plan_id, "m": module} for module in modules],
        )
        db.execute(
            sa.text(
                "INSERT INTO plan_limits (plan_id, limit_key, limit_value) VALUES (:p, :k, :v)"
            ),
            [
                {"p": plan_id, "k": "active_courts", "v": courts},
                {"p": plan_id, "k": "staff_users", "v": staff},
            ],
        )


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
