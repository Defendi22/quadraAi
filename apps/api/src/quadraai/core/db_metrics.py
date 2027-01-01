"""Uso do pool e comandos lentos (PLAN.md, seção 17.4)."""

import threading
import time
from typing import Any

from sqlalchemy import Engine, event

from quadraai.core import metrics

SLOW_SECONDS = 0.5


def watch_engine(engine: Engine, role: str, limit: int) -> None:
    metrics.CONNECTIONS_LIMIT.labels(role).set(limit)
    gauge = metrics.CONNECTIONS.labels(role)
    slow = metrics.SLOW_STATEMENTS.labels(role)
    lock = threading.Lock()
    # Um conjunto, e não uma soma: uma conexão que falha é devolvida sem ter sido entregue.
    in_use: set[int] = set()

    @event.listens_for(engine, "checkout")
    def _taken(_: Any, record: Any, __: Any) -> None:
        with lock:
            in_use.add(id(record))
            gauge.set(len(in_use))

    @event.listens_for(engine, "checkin")
    def _returned(_: Any, record: Any) -> None:
        with lock:
            in_use.discard(id(record))
            gauge.set(len(in_use))

    @event.listens_for(engine, "before_cursor_execute")
    def _started(_: Any, __: Any, ___: Any, ____: Any, context: Any, _____: Any) -> None:
        if context:
            context.quadraai_started = time.perf_counter()

    def finished(context: Any) -> None:
        started = getattr(context, "quadraai_started", None)
        if started is not None and time.perf_counter() - started > SLOW_SECONDS:
            slow.inc()

    @event.listens_for(engine, "after_cursor_execute")
    def _finished(_: Any, __: Any, ___: Any, ____: Any, context: Any, _____: Any) -> None:
        finished(context)

    @event.listens_for(engine, "handle_error")
    def _failed(failure: Any) -> None:
        # O mais lento de todos é o que passou do tempo limite.
        finished(failure.execution_context)
