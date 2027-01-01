"""Cria o banco e os papéis do PostgreSQL. Pode ser repetido sem efeito colateral.

Roda uma vez por ambiente, com um papel administrador que a aplicação nunca usa.
"""

import os

import psycopg
from psycopg import sql
from sqlalchemy import make_url

ROLE_VARIABLES = {
    "app_owner": "QUADRAAI_OWNER_DATABASE_URL",
    "app_api": "QUADRAAI_API_DATABASE_URL",
    "app_worker": "QUADRAAI_WORKER_DATABASE_URL",
    "app_platform": "QUADRAAI_PLATFORM_DATABASE_URL",
}


def bootstrap_database() -> str:
    admin = make_url(os.environ["QUADRAAI_ADMIN_DATABASE_URL"])
    owner = make_url(os.environ["QUADRAAI_OWNER_DATABASE_URL"])
    database = owner.database
    if not database:
        raise ValueError("QUADRAAI_OWNER_DATABASE_URL precisa indicar o banco.")

    dsn = admin.set(drivername="postgresql").render_as_string(hide_password=False)
    with psycopg.connect(dsn, autocommit=True) as connection:
        # Papéis valem para o servidor todo, então duas execuções não podem se cruzar.
        connection.execute("SELECT pg_advisory_lock(727001)")
        # Em banco gerenciado o administrador não é superusuário. Assim ele pode agir como os
        # papéis que criar, o que é preciso para entregar o banco a app_owner.
        connection.execute("SET createrole_self_grant = 'set'")
        for role, variable in ROLE_VARIABLES.items():
            url = make_url(os.environ[variable])
            if url.username != role or not url.password:
                raise ValueError(f"{variable} precisa usar o papel {role}, com senha.")
            exists = connection.execute(
                "SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)
            ).fetchone()
            connection.execute(
                sql.SQL("{} ROLE {} LOGIN PASSWORD {}").format(
                    sql.SQL("ALTER" if exists else "CREATE"),
                    sql.Identifier(role),
                    sql.Literal(url.password),
                )
            )
        # Um papel novo nasce sem poderes. Conferir vale também para os que já existiam.
        if excessive := connection.execute(
            "SELECT rolname FROM pg_roles WHERE rolname = ANY(%s)"
            " AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)",
            (list(ROLE_VARIABLES),),
        ).fetchall():
            raise ValueError(f"Papéis com poderes demais: {', '.join(row[0] for row in excessive)}")
        if not connection.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (database,)
        ).fetchone():
            connection.execute(
                sql.SQL("CREATE DATABASE {} OWNER app_owner").format(sql.Identifier(database))
            )
        # Só o dono do banco muda quem entra nele.
        connection.execute("SET ROLE app_owner")
        connection.execute(
            sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(database))
        )
        connection.execute(
            sql.SQL("GRANT CONNECT ON DATABASE {} TO app_api, app_worker, app_platform").format(
                sql.Identifier(database)
            )
        )
    return database
