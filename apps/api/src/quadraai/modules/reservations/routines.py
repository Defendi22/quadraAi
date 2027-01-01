"""Rotinas do worker: vencer pedidos, concluir jogos renovar horários fixos e conferir
a agenda (PLAN.md, seção 6.6).
"""

from uuid import UUID

from sqlalchemy import func, select, text

from quadraai.core.db import transaction
from quadraai.core.logging import logger
from quadraai.core.scope import Scope
from quadraai.modules.reservations import recurring, service, states
from quadraai.modules.reservations.models import Reservation
from quadraai.modules.reservations.recurrence import WINDOW_DAYS

BATCH = 100
# Antes de qualquer id.
START = UUID(int=0)


def settle_due() -> int:
    """Encerra o que o relógio encerra. Cada reserva tem a própria transação."""
    with transaction("worker") as db:
        rows = db.execute(text("SELECT * FROM due_reservations(:n)"), {"n": BATCH}).all()
    done = 0
    for tenant_id, reservation_id in rows:
        try:
            done += _settle(tenant_id, reservation_id)
        except Exception as error:
            logger.error(
                "reservation_settle_failed",
                extra={"tenant_id": tenant_id, "reservation_id": reservation_id},
                exc_info=error,
            )
    return done


def _settle(tenant_id: UUID, reservation_id: UUID) -> bool:
    with transaction("worker", tenant_id=tenant_id) as db:
        # Se alguém está mexendo nela agora, a próxima passada resolve.
        row = db.scalar(
            select(Reservation)
            .where(Reservation.tenant_id == tenant_id, Reservation.id == reservation_id)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            return False
        now = db.scalars(select(func.now())).one()
        after: states.Status
        if row.expires_at and row.expires_at <= now:
            after = "expired"
        elif row.status == "confirmed" and row.ends_at <= now:
            after = "completed"
        else:
            return False
        service.change_status(Scope(db, tenant_id, None), row, after, "system")
        return True


def extend_recurring(after: UUID = START) -> UUID | None:
    """Mantém oito semanas de jogos em um lote de horários fixos. Devolve de onde continuar.

    Um horário que não dá para renovar agora continua na lista, então a posição evita que ele
    segure os seguintes.
    """
    with transaction("worker") as db:
        rows = db.execute(
            text("SELECT * FROM due_recurring(:after, :window, :n)"),
            {"after": after, "window": WINDOW_DAYS, "n": BATCH},
        ).all()
    for tenant_id, recurring_id in rows:
        try:
            with transaction("worker", tenant_id=tenant_id) as db:
                recurring.extend(Scope(db, tenant_id, None), recurring_id)
        except Exception as error:
            logger.error(
                "recurring_extend_failed",
                extra={"tenant_id": tenant_id, "recurring_id": recurring_id},
                exc_info=error,
            )
    return rows[-1].recurring_id if len(rows) == BATCH else None


def clean_up() -> None:
    with transaction("worker") as db:
        db.execute(text("SELECT purge_reservation_leftovers()"))


def check_allocations() -> int:
    """Reserva sem ocupação, ou o contrário, é um defeito que permitiria conflito."""
    with transaction("worker") as db:
        found: int = db.execute(text("SELECT count_allocation_mismatches()")).scalar_one()
    if found:
        logger.error("allocation_mismatch", extra={"count": found})
    return found
