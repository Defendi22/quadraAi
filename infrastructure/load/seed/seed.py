"""Dados fictícios em volume. Roda no contêiner "migrate", com o papel dono das tabelas.

python /load/seed.py data      cria as arenas e meses de reservas
python /load/seed.py target    escreve o que o k6 precisa saber, com sessões novas
"""

import json
import os
import sys
from pathlib import Path
from uuid import UUID, uuid7

from sqlalchemy import Engine, create_engine, text

from quadraai.cli import _create_platform_admin
from quadraai.core import security
from quadraai.core.config import get_settings
from quadraai.core.db import transaction
from quadraai.modules.identity import auth_service
from quadraai.modules.platform import service
from quadraai.modules.platform.plans import list_plans
from quadraai.modules.platform.schemas import CreateTenantInput

PREFIX = "carga-"
ROLES = ("owner", "reception", "reception")


def _check_target(engine: Engine) -> None:
    """Recusa qualquer banco que tenha uma arena que não seja deste teste."""
    domain = get_settings().base_domain
    if os.environ.get("CARGA_ALVO") != domain:
        sys.exit(f"Recusado: repita o domínio do alvo em CARGA_ALVO. O configurado é {domain}.")
    labels = domain.split(".")
    if labels[-1] != "test" and not {"homologacao", "staging", "carga"} & set(labels):
        sys.exit(f"Recusado: {domain} não parece um ambiente de teste.")
    with engine.connect() as db:
        others = db.scalar(
            text("SELECT count(*) FROM tenants WHERE slug NOT LIKE :mine"), {"mine": f"{PREFIX}%"}
        )
    if others:
        sys.exit(f"Recusado: o banco tem {others} arenas que não são deste teste.")


def _create_arenas(engine: Engine, amount: int) -> None:
    """Pelo mesmo serviço do console, para nascerem iguais às de verdade."""
    password = os.environ.get("CARGA_SENHA") or security.new_token()[0]
    admin_email = "super@carga.example.com"
    _create_platform_admin(admin_email, "Super", password, None)
    plans = {view.plan.code: view.plan.id for view in list_plans()}
    password_hash = security.hash_password(password)
    with engine.connect() as db:
        admin_id: UUID = db.execute(
            text("SELECT id FROM users WHERE email = :email"), {"email": admin_email}
        ).scalar_one()
    for number in range(1, amount + 1):
        slug = f"{PREFIX}{number:04}"
        tenant_id = service.create_tenant(
            CreateTenantInput(
                name=f"Arena Carga {number}", slug=slug, timezone="America/Sao_Paulo",
                plan_id=plans["premium" if number == 1 else "profissional"],
                owner_email=f"convite@{slug}.example.com",
            ),
            admin_id,
        )  # fmt: skip
        with engine.begin() as db:
            for position, role in enumerate(ROLES):
                user_id = uuid7()
                db.execute(
                    text(
                        "INSERT INTO users (id, email, name, password_hash, email_verified_at)"
                        " VALUES (:id, :email, :name, :hash, now())"
                    ),
                    {"id": user_id, "email": f"equipe{position}@{slug}.example.com",
                     "name": f"Equipe {position}", "hash": password_hash},
                )  # fmt: skip
                db.execute(
                    text(
                        "INSERT INTO tenant_users (tenant_id, user_id, role_id)"
                        " SELECT :t, :u, id FROM roles WHERE tenant_id = :t AND key = :role"
                    ),
                    {"t": tenant_id, "u": user_id, "role": role},
                )


def data() -> None:
    engine = create_engine(os.environ["QUADRAAI_OWNER_DATABASE_URL"])
    _check_target(engine)
    with engine.connect() as db:
        if db.scalar(text("SELECT count(*) FROM tenants")):
            sys.exit("O banco já tem os dados do teste.")
    _create_arenas(engine, int(os.environ.get("CARGA_ARENAS", "100")))
    volume = Path(__file__).with_name("volume.sql").read_text(encoding="utf-8")
    with engine.begin() as db:
        # Um link cifrado de verdade: a tela da reserva o decifra.
        sealed = security.encrypt(security.new_token()[0])
        db.execute(text("SELECT set_config('carga.link', :link, true)"), {"link": sealed})
        # Direto no driver, que aceita vários comandos de uma vez.
        db.connection.cursor().execute(volume)
        wrong = db.scalar(text("SELECT count_allocation_mismatches()"))
        if wrong:
            sys.exit(f"Os dados saíram errados: {wrong} diferenças entre reservas e alocações.")
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as db:
        db.execute(text("VACUUM ANALYZE"))
        for table in ("tenants", "reservations", "court_allocations", "notifications", "payments"):
            print(table, db.scalar(text(f"SELECT count(*) FROM {table}")))  # noqa: S608
        size = "SELECT pg_size_pretty(pg_database_size(current_database()))"
        print("tamanho", db.scalar(text(size)))


def target() -> None:
    """Uma sessão por pessoa. O login tem um teste só dele, porque a senha é lenta de propósito."""
    engine = create_engine(os.environ["QUADRAAI_OWNER_DATABASE_URL"])
    _check_target(engine)
    arenas = []
    with engine.connect() as db:
        for row in db.execute(
            text(
                """
                SELECT t.id, t.slug,
                  ARRAY(SELECT m.user_id FROM tenant_users m WHERE m.tenant_id = t.id
                        ORDER BY m.id) AS people,
                  ARRAY(SELECT json_build_object('id', c.id, 'modality_id',
                          (SELECT x.modality_id FROM court_modalities x
                           WHERE x.tenant_id = t.id AND x.court_id = c.id LIMIT 1))
                        FROM courts c WHERE c.tenant_id = t.id ORDER BY c.position) AS courts,
                  ARRAY(SELECT r.id::text FROM reservations r WHERE r.tenant_id = t.id
                        AND r.starts_at > now() - interval '1 day' ORDER BY r.starts_at LIMIT 60
                       ) AS reservations,
                  ARRAY(SELECT c.id::text FROM customers c WHERE c.tenant_id = t.id
                        ORDER BY c.id LIMIT 200) AS customers
                FROM tenants t ORDER BY t.slug
                """
            )
        ):
            tokens = []
            for user_id in row.people:
                with transaction("api", user_id=user_id) as session:
                    client = auth_service.Client(None, "carga")
                    tokens.append(auth_service._issue(session, user_id, client).access_token)
            arenas.append(
                {"id": str(row.id), "slug": row.slug, "tokens": tokens, "courts": row.courts,
                 "reservations": row.reservations, "customers": row.customers}
            )  # fmt: skip
    json.dump({"domain": get_settings().base_domain, "arenas": arenas}, sys.stdout)


if __name__ == "__main__":
    {"data": data, "target": target}[sys.argv[1]]()
