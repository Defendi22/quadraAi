"""Métricas no formato do Prometheus (PLAN.md, seção 17.4).

Só totais: nenhum rótulo identifica arena ou pessoa, e todo rótulo tem poucos valores possíveis.
São servidas em uma porta à parte, que o Nginx não conhece.
"""

import hashlib
import multiprocessing
import os
import tempfile
import threading
from collections.abc import Callable
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

from quadraai.core.logging import logger


def _shared_directory() -> str | None:
    """Onde os processos da API somam os números. Nulo quando há um processo só.

    O Uvicorn com --workers cria os processos, e o Prometheus chega a um deles por vez. A chave do
    processo pai é a mesma para todos e muda a cada início, então a contagem de uma execução
    anterior não volta.
    """
    if multiprocessing.parent_process() is None:
        return None
    run = hashlib.sha256(multiprocessing.current_process().authkey).hexdigest()[:16]
    path = Path(tempfile.gettempdir()) / f"quadraai-metrics-{run}"
    path.mkdir(mode=0o700, exist_ok=True)
    return str(path)


# A biblioteca lê a variável ao ser importada, então a ordem importa.
if _shared := _shared_directory():
    os.environ["PROMETHEUS_MULTIPROC_DIR"] = _shared

from prometheus_client import (  # noqa: E402
    CollectorRegistry,
    Counter,
    Gauge,
    Histogram,
    disable_created_metrics,
)
from prometheus_client.exposition import MetricsHandler  # noqa: E402
from prometheus_client.multiprocess import (  # noqa: E402
    MultiProcessCollector,
    mark_process_dead,
)

disable_created_metrics()  # type: ignore[no-untyped-call]
REGISTRY = CollectorRegistry()

REQUESTS = Histogram(
    "quadraai_http_request_duration_seconds",
    "Duração das requisições, pelo modelo da rota",
    ["route", "method", "status"],
    # 300 ms e 500 ms são as metas do RNF-01.
    buckets=(0.05, 0.1, 0.3, 0.5, 1, 3, 10),
    registry=REGISTRY,
)
CONFLICTS = Counter(
    "quadraai_conflicts", "Respostas 409, pelo código do erro", ["code"], registry=REGISTRY
)
RESERVATIONS_CREATED = Counter(
    "quadraai_reservations_created", "Reservas criadas", ["source"], registry=REGISTRY
)
RESERVATIONS_EXPIRED = Counter(
    "quadraai_reservations_expired", "Pedidos que venceram sem resposta", registry=REGISTRY
)
EMAILS = Counter(
    "quadraai_emails", "Tentativas de envio de e-mail", ["result"], registry=REGISTRY
)  # fmt: skip
CONNECTIONS = Gauge(
    "quadraai_db_connections_in_use", "Conexões com o banco em uso", ["role"],
    registry=REGISTRY, multiprocess_mode="livesum",
)  # fmt: skip
CONNECTIONS_LIMIT = Gauge(
    "quadraai_db_connections_limit", "Máximo de conexões com o banco", ["role"],
    registry=REGISTRY, multiprocess_mode="livesum",
)  # fmt: skip
SLOW_STATEMENTS = Counter(
    "quadraai_db_slow_statements", "Comandos SQL acima de 500 ms", ["role"], registry=REGISTRY
)

# Uma série que já nasce em 1 esconde a primeira falha do cálculo de aumento.
for _result in ("sent", "failed", "refused"):
    EMAILS.labels(_result)

_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"})


def observe_request(route: str, method: str, status: int, seconds: float) -> None:
    # Quem chama pode inventar o método.
    method = method if method in _METHODS else "other"
    REQUESTS.labels(route, method, str(status)).observe(seconds)


class _Server(ThreadingHTTPServer):
    # Todos os processos da API escutam a mesma porta, e qualquer um responde por todos.
    allow_reuse_port = True
    daemon_threads = True


def _forget_dead_processes(directory: str) -> None:
    """As conexões de um processo que caiu não estão mais em uso."""
    if not Path("/proc/self").exists():
        return
    for file in Path(directory).glob("gauge_live*.db"):
        pid = file.stem.rpartition("_")[2]
        if not Path("/proc", pid).exists():
            file.unlink(missing_ok=True)


class _Shared(MultiProcessCollector):
    def collect(self) -> Any:
        _forget_dead_processes(self._path)
        return super().collect()  # type: ignore[no-untyped-call]


def serve(port: int) -> Callable[[], None]:
    """Abre a porta das métricas e devolve como fechar. Zero não abre."""
    if not port:
        return lambda: None
    registry = REGISTRY
    if _shared:
        registry = CollectorRegistry()
        _Shared(registry, path=_shared)  # type: ignore[no-untyped-call]
    try:
        server = _Server(("", port), MetricsHandler.factory(registry))
    except OSError as error:
        # Atender as arenas vale mais do que medir. A falta das métricas tem o próprio alerta.
        logger.error("metrics_unavailable", exc_info=error)
        return lambda: None
    threading.Thread(target=server.serve_forever, name="metrics", daemon=True).start()

    def close() -> None:
        server.shutdown()
        server.server_close()
        if _shared:
            mark_process_dead(os.getpid(), _shared)  # type: ignore[no-untyped-call]

    return close
