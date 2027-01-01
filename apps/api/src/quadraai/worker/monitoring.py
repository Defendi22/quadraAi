"""O que só o worker mede: fila, certificados, agenda e o próprio andamento (seção 17.4)."""

from collections.abc import Iterator

from prometheus_client import Gauge
from prometheus_client.core import GaugeMetricFamily
from prometheus_client.registry import Collector
from sqlalchemy import text

from quadraai.core.db import transaction
from quadraai.core.logging import logger
from quadraai.core.metrics import REGISTRY
from quadraai.modules.domains.checks import PlatformCertificate

LOOPS = ("tasks", "domains")


def _gauge(name: str, help_text: str, *labels: str) -> Gauge:
    # Registrada só por start(): na API, estes números seriam sempre zero.
    return Gauge(f"quadraai_{name}", help_text, labels, registry=None)


HEARTBEAT = _gauge("worker_last_pass_timestamp_seconds", "Última volta completa", "loop")
MISMATCHES = _gauge("allocation_mismatches", "Diferenças entre reservas e alocações")
CHECKED_AT = _gauge("allocation_check_timestamp_seconds", "Última conferência da agenda")
AT_RISK = _gauge("certificates_at_risk", "Certificados ausentes ou sem renovar", "scope")
EXPIRY = _gauge("certificate_expiry_timestamp_seconds", "Vencimento mais próximo", "scope")


def beat(loop: str) -> None:
    HEARTBEAT.labels(loop).set_to_current_time()


def record_allocations(found: int) -> None:
    MISMATCHES.set(found)
    CHECKED_AT.set_to_current_time()


def record_platform(found: PlatformCertificate | None) -> None:
    if found is None:
        return
    AT_RISK.labels("platform").set(found.at_risk)
    if found.ends_at:
        EXPIRY.labels("platform").set(found.ends_at.timestamp())


class Totals(Collector):
    """Lidos do banco a cada coleta. As funções devolvem só somas, sem dizer de qual arena."""

    def collect(self) -> Iterator[GaugeMetricFamily]:
        try:
            with transaction("worker") as db:
                outbox = db.execute(text("SELECT * FROM outbox_totals()")).one()
                certificates = db.execute(text("SELECT * FROM certificate_totals()")).one()
        except Exception as error:
            # Sem banco, as outras métricas do worker ainda ajudam a entender o problema.
            logger.error("metrics_totals_failed", exc_info=error)
            return
        for name, help_text, value in (
            ("outbox_pending", "Tarefas na fila", outbox.pending),
            ("outbox_retrying", "Tarefas que falharam e vão tentar de novo", outbox.retrying),
            ("outbox_dead", "Tarefas que esgotaram as tentativas", outbox.dead),
            ("outbox_delay_seconds", "Espera da tarefa mais atrasada", outbox.delay_seconds),
        ):
            yield GaugeMetricFamily(f"quadraai_{name}", help_text, value=value)
        AT_RISK.labels("custom").set(certificates.at_risk)
        if certificates.next_expiry:
            EXPIRY.labels("custom").set(certificates.next_expiry.timestamp())
        else:
            EXPIRY.remove("custom")


def start() -> None:
    # Totals vem primeiro porque atualiza duas das seguintes.
    for collector in (Totals(), HEARTBEAT, MISMATCHES, CHECKED_AT, AT_RISK, EXPIRY):
        REGISTRY.register(collector)
    for loop in LOOPS:
        beat(loop)
