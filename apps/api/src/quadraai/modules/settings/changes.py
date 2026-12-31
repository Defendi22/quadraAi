"""O caminho único de toda alteração de configuração (PLAN.md, seção 9.10).

Trava o tenant, confere a versão lida pelo painel, grava a diferença na auditoria e avança
config_version, tudo na transação da alteração.
"""

from collections.abc import Iterator, Mapping, Sequence
from contextlib import AbstractContextManager, contextmanager
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Protocol
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from quadraai.core.errors import ApiError
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.platform.models import Tenant


class Versioned(Protocol):
    # Só leitura no protocolo: o tipo concreto é Mapped[int].
    @property
    def version(self) -> Any: ...


def lock_tenant(scope: Scope) -> None:
    """Enfileira as alterações de configuração do mesmo tenant.

    Sempre a primeira trava da transação. A ordem fixa evita deadlock, e a contagem dos limites
    do plano deixa de ter corrida. NO KEY UPDATE não bloqueia quem só referencia o tenant.
    """
    scope.db.execute(
        select(Tenant.id).where(Tenant.id == scope.tenant_id).with_for_update(key_share=True)
    )


def plain(value: object) -> Any:
    """Valor pronto para o JSON da auditoria."""
    if isinstance(value, UUID | Decimal):
        return str(value)
    if isinstance(value, date | datetime):
        return value.isoformat()
    if isinstance(value, Mapping):
        return {str(key): plain(item) for key, item in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, str):
        return [plain(item) for item in value]
    return value


def diff(before: Mapping[str, Any], after: Mapping[str, Any]) -> dict[str, list[Any]]:
    """{campo: [antes, depois]}, só do que mudou."""
    pairs = {key: [plain(before.get(key)), plain(value)] for key, value in after.items()}
    return {key: pair for key, pair in pairs.items() if pair[0] != pair[1]}


def check_version(current: int, sent: int) -> None:
    if current != sent:
        raise ApiError(
            409, "version_conflict", "Outra pessoa alterou estes dados. Atualize e tente de novo."
        )


def record(
    scope: Scope,
    action: str,
    entity_type: str,
    entity_id: UUID | None = None,
    changes: dict[str, Any] | None = None,
) -> None:
    """Audita e avança config_version, que invalida o cache da página pública."""
    scope.db.flush()
    scope.db.execute(
        update(Tenant)
        .where(Tenant.id == scope.tenant_id)
        .values(config_version=Tenant.config_version + 1)
        .execution_options(synchronize_session=False)
    )
    audit.record(
        scope.db, action, entity_type, actor_kind="staff", tenant_id=scope.tenant_id,
        actor_user_id=scope.actor_id, entity_id=entity_id, changes=changes,
    )  # fmt: skip


def edit(
    scope: Scope,
    row: Versioned,
    values: Mapping[str, Any],
    *,
    version: int,
    action: str,
    entity_type: str,
    entity_id: UUID | None = None,
    related: Mapping[str, list[Any]] | None = None,
) -> bool:
    """Aplica values em row. Salvar sem mudar nada não gera versão nem auditoria.

    related traz diferenças já gravadas em outras tabelas, como as modalidades de uma quadra.
    """
    check_version(row.version, version)
    changes = diff({key: getattr(row, key) for key in values}, values) | dict(related or {})
    if not changes:
        return False
    for key, value in values.items():
        setattr(row, key, value)
    row.version += 1  # type: ignore[misc]
    record(scope, action, entity_type, entity_id, changes)
    return True


@contextmanager
def unique_field(constraint: str, field: str, message: str) -> Iterator[None]:
    """Traduz a violação de um índice único em um erro no campo correspondente."""
    try:
        yield
    except IntegrityError as error:
        violated = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if violated != constraint:
            raise
        raise ApiError(409, f"{field}_taken", message, fields={field: message}) from error


def unique_name(
    index: str, message: str = "Já existe um item com esse nome."
) -> AbstractContextManager[None]:
    return unique_field(index, "name", message)
