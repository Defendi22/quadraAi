"""Logs em JSON com request_id e tenant_id. Nunca registram dados pessoais nem tokens."""

import json
import logging
import sys
import traceback
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

logger = logging.getLogger("quadraai")

_STANDARD = set(vars(logging.makeLogRecord({}))) | {"message", "asctime", "taskName"}


def describe(error: BaseException) -> str:
    """As linhas do código e o tipo de cada erro, do mais recente à causa.

    A mensagem fica de fora: o banco e o Pydantic repetem nela o que a pessoa digitou. As dos erros
    deste código são fixas. Assim os logs servem para rastrear erros sem guardar dados pessoais.
    """
    parts = []
    seen: set[int] = set()
    pending: list[BaseException | None] = [error]
    while pending:
        current = pending.pop()
        if current is None or id(current) in seen:
            continue
        seen.add(id(current))
        kind = type(current)
        name = f"{kind.__module__}.{kind.__qualname__}"
        # Do banco, só o código do erro e o nome da regra violada.
        rule = getattr(getattr(current, "diag", None), "constraint_name", None)
        details = [str(x) for x in (getattr(current, "sqlstate", None), rule) if x]
        if kind.__module__.startswith("quadraai."):
            details.append(str(current))
        if isinstance(current, OSError) and current.errno:
            details.append(f"errno {current.errno}")
        frames = "".join(traceback.format_tb(current.__traceback__))
        parts.append(f"{frames}{': '.join([name, *details])}")
        if isinstance(current, BaseExceptionGroup):
            pending.extend(current.exceptions)
        pending.append(
            current.__cause__ or (None if current.__suppress_context__ else current.__context__)
        )
    return "\n\n".join(parts)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname.lower(),
            "event": record.getMessage(),
            "request_id": request_id_var.get(),
        }
        data.update({k: v for k, v in vars(record).items() if k not in _STANDARD})
        if record.exc_info and record.exc_info[1]:
            data["exception"] = describe(record.exc_info[1])
        return json.dumps(data, ensure_ascii=False, default=str)


def configure_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    # O Uvicorn repete o erro inteiro, com a mensagem, se ficar com o formato dele.
    for item in (logger, logging.getLogger("uvicorn.error")):
        item.handlers = [handler]
        item.setLevel(logging.INFO)
        item.propagate = False
