"""Conexão com o banco e contexto de tenant.

Este é o único lugar do código que define app.tenant_id e app.user_id. Os valores
duram só a transação, então não vazam entre conexões do pool (PLAN.md, seção 7.4).
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import lru_cache
from typing import Literal
from uuid import UUID

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session

from quadraai.core.config import get_settings
from quadraai.core.db_metrics import watch_engine

Role = Literal["api", "worker", "platform"]
# O que fazer depois de confirmar, guardado na própria sessão.
_AFTER_COMMIT = "after_commit"
_MAX_OVERFLOW = 5


class UnsafeDatabaseRole(RuntimeError):
    pass


@lru_cache
def get_engine(role: Role) -> Engine:
    settings = get_settings()
    url = {
        "api": settings.api_database_url,
        "worker": settings.worker_database_url,
        "platform": settings.platform_database_url,
    }[role]
    engine = create_engine(
        url.get_secret_value(),
        pool_size=settings.db_pool_size,
        max_overflow=_MAX_OVERFLOW,
        pool_pre_ping=True,
        # A mensagem de erro traria os valores gravados, como nome e telefone.
        hide_parameters=True,
        connect_args={
            "options": f"-c statement_timeout={settings.db_statement_timeout_ms} -c timezone=UTC"
        },
    )
    watch_engine(engine, role, settings.db_pool_size + _MAX_OVERFLOW)
    return engine


@contextmanager
def transaction(
    role: Role, *, tenant_id: UUID | None = None, user_id: UUID | None = None
) -> Iterator[Session]:
    """Abre uma transação. Confirma ao sair e desfaz se houver exceção."""
    with Session(get_engine(role), expire_on_commit=False) as session, session.begin():
        set_context(session, tenant_id=tenant_id, user_id=user_id)
        yield session
    for action in session.info.get(_AFTER_COMMIT, ()):
        action()


def after_commit(db: Session, action: Callable[[], None]) -> None:
    """Só acontece se a transação confirmar. Serve para contar o que de fato foi gravado."""
    db.info.setdefault(_AFTER_COMMIT, []).append(action)


def set_context(
    session: Session, *, tenant_id: UUID | None = None, user_id: UUID | None = None
) -> None:
    for name, value in (("app.tenant_id", tenant_id), ("app.user_id", user_id)):
        if value is not None:
            session.execute(
                text("SELECT set_config(:name, :value, true)"), {"name": name, "value": str(value)}
            )


def assert_safe_role(engine: Engine) -> None:
    """Recusa um papel que ignoraria o RLS: superusuário, BYPASSRLS ou dono de tabelas."""
    with engine.connect() as connection:
        row = connection.execute(
            text(
                """
                SELECT current_user AS name, r.rolsuper, r.rolbypassrls,
                       EXISTS (
                         SELECT 1 FROM pg_class c
                         JOIN pg_namespace n ON n.oid = c.relnamespace
                         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
                           AND pg_has_role(current_user, c.relowner, 'MEMBER')
                       ) AS owns_tables
                FROM pg_roles r WHERE r.rolname = current_user
                """
            )
        ).one()
    if row.rolsuper or row.rolbypassrls or row.owns_tables:
        raise UnsafeDatabaseRole(
            f"O papel '{row.name}' ignora o Row Level Security. "
            "Use app_api, app_worker ou app_platform."
        )
