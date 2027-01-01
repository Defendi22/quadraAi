"""Comandos de operação: python -m quadraai.cli <comando>."""

import argparse
import getpass
import json
import os
import sys
from uuid import UUID, uuid7

import pyotp
from sqlalchemy import create_engine, text

from quadraai.core import security, storage
from quadraai.core.bootstrap import bootstrap_database

# Só para as contas de exemplo. O servidor de testes sorteia outra, porque esta é pública.
DEMO_PASSWORD = os.environ.get("QUADRAAI_DEMO_PASSWORD") or "quadra-demo-2027"


def _create_platform_admin(email: str, name: str, password: str, secret: str | None) -> str:
    """Usa o papel dono: nenhuma rota da API consegue criar um Super Admin."""
    security.check_password_strength(password)
    secret = secret or pyotp.random_base32()
    engine = create_engine(os.environ["QUADRAAI_OWNER_DATABASE_URL"])
    with engine.begin() as db:
        user_id = db.execute(
            text(
                """
                INSERT INTO users (id, email, name, password_hash, email_verified_at)
                VALUES (:id, :email, :name, :hash, now())
                ON CONFLICT (email) DO UPDATE SET password_hash = :hash, updated_at = now()
                RETURNING id
                """
            ),
            {"id": uuid7(), "email": email.lower(), "name": name,
             "hash": security.hash_password(password)},
        ).scalar_one()  # fmt: skip
        db.execute(
            text(
                """
                INSERT INTO platform_admins (user_id, totp_secret_encrypted) VALUES (:id, :secret)
                ON CONFLICT (user_id) DO UPDATE
                  SET totp_secret_encrypted = :secret, totp_last_step = 0, status = 'active'
                """
            ),
            {"id": user_id, "secret": security.encrypt(secret)},
        )
    engine.dispose()
    return secret


def _seed_demo() -> None:
    """Três arenas de exemplo, com equipe. Recusa rodar fora de desenvolvimento."""
    from quadraai.core.config import get_settings
    from quadraai.core.errors import ApiError
    from quadraai.modules.platform import service
    from quadraai.modules.platform.plans import list_plans
    from quadraai.modules.platform.schemas import CreateTenantInput

    if get_settings().env not in ("development", "test"):
        sys.exit("Os dados de exemplo só podem ser criados em desenvolvimento.")

    secret = _create_platform_admin(
        "super@quadraai.example.com", "Super Admin", DEMO_PASSWORD,
        os.environ.get("QUADRAAI_DEMO_TOTP_SECRET"),
    )  # fmt: skip
    plans = {view.plan.code: view.plan.id for view in list_plans()}
    arenas = [
        ("Arena Alpha", "arenaalpha", "profissional", "America/Sao_Paulo"),
        ("Arena Beta", "arenabeta", "inicial", "America/Sao_Paulo"),
        ("Arena Gamma", "arenagamma", "premium", "America/Manaus"),
    ]
    engine = create_engine(os.environ["QUADRAAI_OWNER_DATABASE_URL"])
    with engine.connect() as db:
        admin_id: UUID = db.execute(
            text("SELECT id FROM users WHERE email = 'super@quadraai.example.com'")
        ).scalar_one()
    for name, slug, plan, timezone in arenas:
        try:
            service.create_tenant(
                CreateTenantInput(
                    name=name, slug=slug, plan_id=plans[plan], timezone=timezone,
                    owner_email=f"dono@{slug}.example.com",
                ),
                admin_id,
            )  # fmt: skip
        except ApiError as error:
            if error.code != "slug_taken":
                raise

    # Ana trabalha em duas arenas, com funções diferentes.
    people = [
        ("dono@arenaalpha.example.com", "Marina Duarte", [("arenaalpha", "owner")]),
        ("dono@arenabeta.example.com", "Rafael Nunes", [("arenabeta", "owner")]),
        ("dono@arenagamma.example.com", "Célia Tavares", [("arenagamma", "owner")]),
        ("ana@quadraai.example.com", "Ana Prado",
         [("arenaalpha", "admin"), ("arenabeta", "reception")]),
    ]  # fmt: skip
    password_hash = security.hash_password(DEMO_PASSWORD)
    with engine.begin() as db:
        for email, person, links in people:
            db.execute(
                text(
                    "INSERT INTO users (id, email, name, password_hash, email_verified_at)"
                    " VALUES (:id, :email, :name, :hash, now()) ON CONFLICT (email) DO NOTHING"
                ),
                {"id": uuid7(), "email": email, "name": person, "hash": password_hash},
            )
            for slug, role in links:
                db.execute(
                    text(
                        """
                        INSERT INTO tenant_users (tenant_id, user_id, role_id)
                        SELECT t.id, u.id, r.id FROM tenants t
                        JOIN roles r ON r.tenant_id = t.id AND r.key = :role
                        JOIN users u ON u.email = :email WHERE t.slug = :slug
                        ON CONFLICT (tenant_id, user_id) DO NOTHING
                        """
                    ),
                    {"slug": slug, "role": role, "email": email},
                )
        # Os convites de exemplo já foram atendidos acima.
        db.execute(
            text(
                "UPDATE user_tokens SET used_at = now() WHERE used_at IS NULL"
                " AND email LIKE 'dono@arena%.example.com'"
            )
        )
    engine.dispose()
    print(f"Super Admin: super@quadraai.example.com | TOTP: {secret}")
    print(f"Senha de todas as contas de exemplo: {DEMO_PASSWORD}")


def main() -> None:
    parser = argparse.ArgumentParser(prog="quadraai")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("bootstrap-db", help="cria o banco e os papéis")
    commands.add_parser("bootstrap-storage", help="cria os buckets e libera a leitura da mídia")
    commands.add_parser("seed-demo", help="cria arenas de exemplo (desenvolvimento)")
    commands.add_parser("openapi", help="escreve o contrato da API na saída padrão")
    commands.add_parser("totp", help="mostra o código atual do Super Admin de exemplo")
    admin = commands.add_parser("create-platform-admin", help="cria ou atualiza um Super Admin")
    admin.add_argument("--email", required=True)
    admin.add_argument("--name", required=True)
    args = parser.parse_args()

    if args.command == "bootstrap-db":
        print(f"Banco pronto: {bootstrap_database()}")
    elif args.command == "bootstrap-storage":
        storage.bootstrap_buckets()
        print("Armazenamento pronto.")
    elif args.command == "seed-demo":
        _seed_demo()
    elif args.command == "totp":
        print(pyotp.TOTP(os.environ["QUADRAAI_DEMO_TOTP_SECRET"]).now())
    elif args.command == "openapi":
        from quadraai.main import create_app

        spec = json.dumps(create_app().openapi(), ensure_ascii=False, indent=2, sort_keys=True)
        sys.stdout.buffer.write(spec.encode() + b"\n")
    elif args.command == "create-platform-admin":
        password = getpass.getpass("Senha: ")
        secret = _create_platform_admin(args.email, args.name, password, None)
        print("Cadastre no aplicativo autenticador:")
        print(pyotp.TOTP(secret).provisioning_uri(args.email, issuer_name="QuadraAI"))


if __name__ == "__main__":
    main()
