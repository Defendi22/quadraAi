"""Processo de tarefas: consome o outbox e executa rotinas periódicas."""

import signal
import threading
import time
from typing import Any
from uuid import UUID

from sqlalchemy import text

from quadraai.core import metrics
from quadraai.core.config import get_settings
from quadraai.core.db import assert_safe_role, get_engine, transaction
from quadraai.core.logging import configure_logging, logger
from quadraai.modules.domains import checks
from quadraai.modules.notifications import service as notifications
from quadraai.modules.reservations import routines
from quadraai.worker import monitoring
from quadraai.worker.handlers import GIVE_UP, HANDLERS, Handler

MAX_ATTEMPTS = 8
# Com a espera crescente, 30 tentativas cobrem quase um dia sem servidor de e-mail.
PATIENCE = {"notification.email": 30}
LOCK_SECONDS = 120
# Pequeno, para um servidor de e-mail lento não segurar as outras rotinas.
BATCH = 5

type Handlers = dict[str, Handler]


def claim() -> list[tuple[UUID, UUID | None, str, dict[str, Any], int]]:
    """Separa eventos para este processo e libera a transação antes de executar."""
    with transaction("worker") as db:
        rows = db.execute(
            text(
                """
                UPDATE outbox_events SET attempts = attempts + 1, updated_at = now(),
                       locked_until = now() + make_interval(secs => :lock)
                WHERE id IN (
                  SELECT id FROM outbox_events
                  WHERE status = 'pending' AND available_at <= now()
                    AND (locked_until IS NULL OR locked_until < now())
                  ORDER BY available_at, id LIMIT :batch FOR UPDATE SKIP LOCKED
                )
                RETURNING id, tenant_id, type, payload, attempts
                """
            ),
            {"lock": LOCK_SECONDS, "batch": BATCH},
        )
        # RETURNING não tem ordem. O ID tem: um pedido precisa ser avisado antes da resposta.
        return sorted((r.id, r.tenant_id, r.type, r.payload, r.attempts) for r in rows)


def _still_ours(event_id: UUID, attempts: int) -> bool:
    """Renova a reserva do evento. Se ela venceu e outro processo o pegou, ele já não é nosso."""
    with transaction("worker") as db:
        renewed = db.scalar(
            text(
                "UPDATE outbox_events SET locked_until = now() + make_interval(secs => :lock)"
                " WHERE id = :id AND status = 'pending' AND attempts = :attempts RETURNING id"
            ),
            {"lock": LOCK_SECONDS, "id": event_id, "attempts": attempts},
        )
    return renewed is not None


def process_batch(handlers: Handlers = HANDLERS) -> int:
    events = claim()
    for event_id, tenant_id, event_type, payload, attempts in events:
        if not _still_ours(event_id, attempts):
            continue
        extra = {"tenant_id": tenant_id, "event_id": event_id, "type": event_type}
        try:
            handlers[event_type](tenant_id, payload)
        except Exception as error:
            dead = attempts >= PATIENCE.get(event_type, MAX_ATTEMPTS)
            logger.error(
                "outbox_dead" if dead else "outbox_retry",
                extra=extra | {"attempts": attempts},
                exc_info=error,
            )
            if dead and event_type in GIVE_UP:
                GIVE_UP[event_type](tenant_id, payload)
            _finish(event_id, "dead" if dead else "pending", type(error).__name__, attempts)
        else:
            _finish(event_id, "done", None, attempts)
            logger.info("outbox_done", extra=extra)
    return len(events)


def _finish(event_id: UUID, status: str, error: str | None, attempts: int) -> None:
    with transaction("worker") as db:
        db.execute(
            text(
                # O conteúdo é apagado ao concluir, porque pode ter endereço e token cifrado.
                """
                UPDATE outbox_events SET status = :status, last_error = :error,
                  locked_until = NULL, updated_at = now(),
                  payload = CASE WHEN :status = 'done' THEN '{}'::jsonb ELSE payload END,
                  available_at = now() + make_interval(secs => :delay)
                WHERE id = :id
                """
            ),
            {
                "status": status,
                "error": error,
                "id": event_id,
                "delay": 0 if status == "done" else min(15 * 2**attempts, 3600),
            },
        )


def cleanup() -> None:
    with transaction("worker") as db:
        db.execute(text("DELETE FROM rate_limits WHERE expires_at < now()"))
        db.execute(
            text(
                "DELETE FROM outbox_events"
                " WHERE status = 'done' AND updated_at < now() - interval '7 days'"
            )
        )
        # O evento fica, para contar o que houve. O endereço e o link de dentro dele, não.
        db.execute(
            text(
                "UPDATE outbox_events SET payload = '{}' WHERE status = 'dead'"
                " AND payload <> '{}' AND updated_at < now() - interval '30 days'"
            )
        )
        db.execute(text("SELECT purge_expired_records()"))


def watch_domains(stop: threading.Event) -> None:
    """Linha própria: um DNS lento não pode atrasar e-mails e imagens."""
    next_platform = 0.0
    while not stop.is_set():
        try:
            if time.monotonic() >= next_platform:
                found = checks.check_platform_certificate()
                monitoring.record_platform(found)
                # Com um alerta aberto, volta logo: a borda pode só ter reiniciado.
                next_platform = time.monotonic() + (300 if found and found.at_risk else 6 * 3600)
            waiting = checks.check_due() > 0
            monitoring.beat("domains")
            if not waiting:
                stop.wait(2)
        except Exception as error:
            logger.error("worker_error", exc_info=error)
            stop.wait(5)


def main() -> None:
    configure_logging()
    assert_safe_role(get_engine("worker"))
    stop = threading.Event()
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stop.set())
    logger.info("worker_started")
    monitoring.start()
    close_metrics = metrics.serve(get_settings().metrics_port)
    domains = threading.Thread(target=watch_domains, args=(stop,), name="domains")
    domains.start()
    next_cleanup = next_settle = next_extend = next_remind = 0.0
    extended = reminded = routines.START
    while not stop.is_set():
        try:
            if time.monotonic() >= next_cleanup:
                cleanup()
                routines.clean_up()
                notifications.clean_up()
                monitoring.record_allocations(routines.check_allocations())
                next_cleanup = time.monotonic() + 3600
            if time.monotonic() >= next_settle and routines.settle_due() == 0:
                next_settle = time.monotonic() + 60
            if time.monotonic() >= next_extend:
                # Um lote por volta, para uma lista longa não atrasar os e-mails.
                following = routines.extend_recurring(extended)
                extended = following or routines.START
                if following is None:
                    next_extend = time.monotonic() + 3600
            if time.monotonic() >= next_remind:
                last = notifications.queue_reminders(reminded)
                reminded = last or routines.START
                if last is None:
                    next_remind = time.monotonic() + 300
            waiting = process_batch() > 0
            # Só uma volta completa conta: uma rotina que sempre falha também para as outras.
            monitoring.beat("tasks")
            if not waiting:
                stop.wait(2)
        except Exception as error:
            logger.error("worker_error", exc_info=error)
            stop.wait(5)
    domains.join()
    close_metrics()
    logger.info("worker_stopped")


if __name__ == "__main__":
    main()
