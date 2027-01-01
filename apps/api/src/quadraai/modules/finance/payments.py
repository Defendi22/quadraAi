"""Pagamentos e devoluções registrados pela equipe (PLAN.md, seção 12.2).

O saldo nunca é digitado: sai sempre da soma dos lançamentos. Toda escrita trava a reserva antes, o
que impede dois registros ao mesmo tempo de receber ou devolver mais do que o devido.
"""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid7

from sqlalchemy import ColumnElement, Row, Select, Subquery, and_, case, func, or_, select, tuple_
from sqlalchemy.orm import aliased

from quadraai.core import idempotency
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.customers.models import Customer
from quadraai.modules.finance import service as finance
from quadraai.modules.finance.models import Payment
from quadraai.modules.finance.schemas import Due, EntryKind, PaymentInput, Situation
from quadraai.modules.identity.models import User
from quadraai.modules.reservations import service as reservations
from quadraai.modules.reservations import states
from quadraai.modules.reservations.models import Reservation
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.settings import entitlements

MODULE = "finance"
MAX_REPORT_DAYS = 366

_HELD = states.OCCUPYING - states.PENDING
# Na cancelada entra o PIX que chegou antes do cancelamento e ninguém tinha registrado.
_ACCEPTS = _HELD | {"cancelled"}


def _sum(kind: EntryKind) -> ColumnElement[int]:
    return func.coalesce(func.sum(Payment.amount_cents).filter(Payment.kind == kind), 0)


def _sums(scope: Scope, reservation_ids: Collection[UUID] | None = None) -> Subquery:
    """Quanto entrou e quanto saiu em cada reserva, sem os lançamentos cancelados."""
    query = select(
        Payment.reservation_id, _sum("payment").label("paid"), _sum("refund").label("returned")
    ).where(Payment.tenant_id == scope.tenant_id, Payment.voided_at.is_(None))
    if reservation_ids is not None:
        query = query.where(Payment.reservation_id.in_(reservation_ids))
    return query.group_by(Payment.reservation_id).subquery()


@dataclass(frozen=True)
class _Columns:
    """A regra das pendências, em um lugar só: serve para uma reserva e para a lista."""

    net: ColumnElement[int]
    due: ColumnElement[Due | None]
    due_cents: ColumnElement[int]


def _columns(scope: Scope, sums: Subquery) -> _Columns:
    net = func.coalesce(sums.c.paid, 0) - func.coalesce(sums.c.returned, 0)
    held = Reservation.status.in_(_HELD)
    owed = case((held, Reservation.total_cents), else_=0)
    started = Reservation.starts_at <= func.now()
    # Antes de ligar o módulo ninguém registrava, então a falta de registro não quer dizer nada.
    since = entitlements.enabled_since(scope.tenant_id, MODULE)
    tracked = or_(Reservation.starts_at >= since, func.coalesce(sums.c.paid, 0) > 0)
    due = case(
        (Reservation.account_closed_at.is_not(None), None),
        (net > owed, "refund"),
        (and_(held, started, net < owed, tracked), "receive"),
        (
            and_(Reservation.status == "confirmed", ~started, net < Reservation.deposit_cents),
            "deposit",
        ),
        else_=None,
    )
    due_cents = case(
        (due == "refund", net - owed),
        (due == "receive", owed - net),
        (due == "deposit", Reservation.deposit_cents - net),
        else_=0,
    )
    return _Columns(net, due, due_cents)


# Uma reserva ------------------------------------------------------------------------------

type EntryView = Row[Payment, str | None, str | None]


def cancelled_late(row: Reservation) -> bool:
    """Cancelada depois do prazo que o cliente aceitou. Ajuda a decidir se devolve."""
    if row.cancelled_at is None:
        return False
    notice = timedelta(minutes=row.policy_snapshot["cancel_until_minutes"])
    return row.cancelled_at > row.starts_at - notice


@dataclass(frozen=True)
class Account:
    reservation: Reservation
    paid_cents: int
    returned_cents: int
    due: Due | None
    due_cents: int
    entries: list[EntryView]

    @property
    def net_cents(self) -> int:
        return self.paid_cents - self.returned_cents

    @property
    def missing_cents(self) -> int:
        """O que ainda dá para receber."""
        if self.reservation.status not in _ACCEPTS:
            return 0
        return max(0, self.reservation.total_cents - self.net_cents)

    @property
    def situation(self) -> Situation:
        if self.returned_cents and self.net_cents <= 0:
            return "refunded"
        if self.net_cents >= self.reservation.total_cents:
            return "paid"
        return "partial" if self.net_cents > 0 else "unpaid"


def _entries(scope: Scope) -> Select[Payment, str | None, str | None]:
    """Lançamentos, com o nome de quem registrou e de quem cancelou."""
    author, voider = aliased(User), aliased(User)
    return (
        select(Payment, author.name, voider.name)
        .outerjoin(author, author.id == Payment.recorded_by)
        .outerjoin(voider, voider.id == Payment.voided_by)
        .where(Payment.tenant_id == scope.tenant_id)
        .execution_options(populate_existing=True)
    )


def account(scope: Scope, reservation_id: UUID) -> Account:
    """Tudo que entrou e saiu por uma reserva, e o que falta."""
    sums = _sums(scope, [reservation_id])
    columns = _columns(scope, sums)
    found = scope.db.execute(
        select(
            Reservation,
            func.coalesce(sums.c.paid, 0),
            func.coalesce(sums.c.returned, 0),
            columns.due,
            columns.due_cents,
        )
        .outerjoin(sums, sums.c.reservation_id == Reservation.id)
        .where(Reservation.tenant_id == scope.tenant_id, Reservation.id == reservation_id)
        .execution_options(populate_existing=True)
    ).one_or_none()
    if found is None:
        raise not_found()
    entries = scope.db.execute(
        _entries(scope).where(Payment.reservation_id == reservation_id).order_by(Payment.id)
    )
    row, paid, returned, due, due_cents = found
    return Account(row, paid, returned, due, due_cents, list(entries))


def net_cents(scope: Scope, reservation_id: UUID) -> int:
    """O que a arena tem desta reserva agora."""
    sums = _sums(scope, [reservation_id])
    return scope.db.scalar(select(sums.c.paid - sums.c.returned)) or 0


def record(
    scope: Scope, reservation_id: UUID, kind: EntryKind, data: PaymentInput, *, key: str
) -> Account:
    """Registra o que entrou ou saiu. Repetir a mesma chave não lança de novo."""
    payment_id = uuid7()
    request = data.model_dump(mode="json") | {"reservation_id": str(reservation_id), "kind": kind}
    claimed = idempotency.claim(
        scope.db, scope.tenant_id, f"payment:{scope.actor_id}", key, request, payment_id
    )
    if claimed != payment_id:
        return account(scope, reservation_id)

    reservation = reservations.locked(scope, reservation_id)
    before = account(scope, reservation_id)
    today = reservations.db_now(scope.db).astimezone(scheduling.get_timezone(scope)).date()
    if data.paid_on > today:
        raise invalid(paid_on="Esta data ainda não chegou.")
    if data.paid_on < today - timedelta(days=MAX_REPORT_DAYS):
        raise invalid(paid_on="Use uma data dos últimos 12 meses.")
    if kind == "refund":
        if data.amount_cents > before.net_cents:
            raise invalid(amount_cents="O valor passa do que foi recebido por esta reserva.")
    elif reservation.status not in _ACCEPTS:
        raise ApiError(409, "payment_not_allowed", "Só dá para receber por uma reserva confirmada.")
    elif data.amount_cents > before.missing_cents:
        raise invalid(amount_cents="O valor passa do que falta receber por esta reserva.")

    scope.db.add(
        Payment(
            id=payment_id, tenant_id=scope.tenant_id, reservation_id=reservation_id, kind=kind,
            method=data.method, amount_cents=data.amount_cents, paid_on=data.paid_on,
            recorded_by=scope.actor_id,
        )
    )  # fmt: skip
    # A conta mudou, então o que foi dado por resolvido precisa de outro olhar.
    reservation.account_closed_at = None
    scope.db.flush()
    _audit(
        scope, "recorded" if kind == "payment" else "refunded", reservation,
        amount_cents=data.amount_cents, method=data.method, paid_on=str(data.paid_on),
    )  # fmt: skip
    return account(scope, reservation_id)


def may_void(scope: Scope, entry: Payment, permissions: Collection[str]) -> bool:
    """Quem cuida das devoluções cancela qualquer um. Quem só recebe, o que registrou."""
    if "payments.refund" in permissions:
        return True
    own = entry.kind == "payment" and entry.recorded_by == scope.actor_id
    return own and "payments.record" in permissions


def void(scope: Scope, payment_id: UUID, reason: str, permissions: Collection[str]) -> Account:
    """Cancela um lançamento errado. Ele continua visível, riscado."""
    mine = Payment.tenant_id == scope.tenant_id, Payment.id == payment_id
    reservation_id = scope.db.scalar(select(Payment.reservation_id).where(*mine))
    if reservation_id is None:
        raise not_found()
    reservation = reservations.locked(scope, reservation_id)
    entry = scope.db.scalars(
        select(Payment).where(*mine).execution_options(populate_existing=True)
    ).one()
    if not may_void(scope, entry, permissions):
        raise ApiError(
            403, "permission_denied", "Seu acesso só permite cancelar o que você registrou."
        )
    before = account(scope, reservation_id)
    if entry.voided_at:
        return before
    if entry.kind == "payment" and entry.amount_cents > before.net_cents:
        raise ApiError(
            409, "refund_depends_on_payment",
            "Parte deste valor já foi devolvida. Cancele a devolução antes.",
        )  # fmt: skip
    entry.voided_at = reservations.db_now(scope.db)
    entry.voided_by = scope.actor_id
    entry.void_reason = reason
    reservation.account_closed_at = None
    scope.db.flush()
    _audit(
        scope, "voided", reservation,
        amount_cents=entry.amount_cents, method=entry.method, kind=entry.kind,
    )  # fmt: skip
    return account(scope, reservation_id)


def close(scope: Scope, reservation_id: UUID, *, closed: bool) -> Account:
    """Dá a conta por resolvida como está, ou volta atrás."""
    reservation = reservations.locked(scope, reservation_id)
    if closed == (reservation.account_closed_at is not None):
        return account(scope, reservation_id)
    before = account(scope, reservation_id)
    if closed and before.due is None:
        raise ApiError(409, "nothing_due", "Esta reserva não tem nada pendente.")
    reservation.account_closed_at = reservations.db_now(scope.db) if closed else None
    scope.db.flush()
    details = {"due": before.due, "amount_cents": before.due_cents} if closed else {}
    _audit(scope, "closed" if closed else "reopened", reservation, **details)
    return account(scope, reservation_id)


def _audit(scope: Scope, action: str, reservation: Reservation, **details: Any) -> None:
    # O nome sai do cadastro na hora de ler, e some do histórico se a pessoa for anonimizada.
    audit.record(
        scope.db, f"payment.{action}", "payment", actor_kind="staff", tenant_id=scope.tenant_id,
        actor_user_id=scope.actor_id, entity_id=reservation.id,
        changes={"customer_id": str(reservation.customer_id), "code": reservation.code} | details,
    )  # fmt: skip


# Caixa ------------------------------------------------------------------------------------


@dataclass(frozen=True)
class MethodTotal:
    method: str
    received_cents: int
    refunded_cents: int


def _between(scope: Scope, first: date, last: date) -> tuple[ColumnElement[bool], ...]:
    if last < first:
        raise invalid(to="O fim precisa ser igual ou depois do começo.")
    if (last - first).days > MAX_REPORT_DAYS:
        raise invalid(to="Escolha um período de até 12 meses.")
    return Payment.tenant_id == scope.tenant_id, Payment.paid_on.between(first, last)


def totals(scope: Scope, first: date, last: date) -> list[MethodTotal]:
    """O que entrou e saiu no período, por forma de pagamento."""
    rows = scope.db.execute(
        select(Payment.method, _sum("payment"), _sum("refund"))
        .where(*_between(scope, first, last), Payment.voided_at.is_(None))
        .group_by(Payment.method)
    )
    found = {method: MethodTotal(method, paid, returned) for method, paid, returned in rows}
    # A ordem é a que a arena escolheu para as formas de pagamento.
    return [found[key] for key in _method_order(scope) if key in found]


def _method_order(scope: Scope) -> list[str]:
    return [row.method for row in finance.list_methods(scope)]


type CashView = Row[Payment, str | None, str | None, Reservation, Customer]


def list_entries(
    scope: Scope, first: date, last: date, *, cursor: UUID | None, limit: int
) -> list[CashView]:
    """Os lançamentos do período, do mais novo para o mais antigo, com os cancelados."""
    query = (
        _entries(scope)
        .add_columns(Reservation, Customer)
        .join(
            Reservation,
            and_(
                Reservation.tenant_id == Payment.tenant_id,
                Reservation.id == Payment.reservation_id,
            ),
        )
        .join(
            Customer,
            and_(
                Customer.tenant_id == Reservation.tenant_id,
                Customer.id == Reservation.customer_id,
            ),
        )
        .where(*_between(scope, first, last))
        .order_by(Payment.paid_on.desc(), Payment.id.desc())
        .limit(limit)
    )
    if cursor:
        edge = (
            select(Payment.paid_on, Payment.id)
            .where(Payment.tenant_id == scope.tenant_id, Payment.id == cursor)
            .scalar_subquery()
        )
        query = query.where(tuple_(Payment.paid_on, Payment.id) < edge)
    return list(scope.db.execute(query))


# Pendências -------------------------------------------------------------------------------

type PendingView = Row[Reservation, str, str, Customer, int, int]


@dataclass(frozen=True)
class DueTotal:
    due: Due
    count: int
    total_cents: int


def pending_totals(scope: Scope) -> list[DueTotal]:
    sums = _sums(scope)
    columns = _columns(scope, sums)
    each = (
        select(columns.due.label("due"), columns.due_cents.label("cents"))
        .select_from(Reservation)
        .outerjoin(sums, sums.c.reservation_id == Reservation.id)
        .where(Reservation.tenant_id == scope.tenant_id)
        .subquery()
    )
    rows = scope.db.execute(
        select(each.c.due, func.count(), func.sum(each.c.cents))
        .where(each.c.due.is_not(None))
        .group_by(each.c.due)
    )
    return [DueTotal(due, count, total) for due, count, total in rows]


def pending(scope: Scope, due: Due, *, cursor: UUID | None, limit: int) -> list[PendingView]:
    """Reservas com algo a resolver. No sinal, primeiro o próximo jogo; no resto, o último."""
    sums = _sums(scope)
    columns = _columns(scope, sums)
    order = tuple_(Reservation.starts_at, Reservation.id)
    soonest = due == "deposit"
    query = (
        reservations.views(scope)
        .add_columns(columns.net, columns.due_cents)
        .outerjoin(sums, sums.c.reservation_id == Reservation.id)
        .where(columns.due == due)
        .limit(limit)
    )
    if cursor:
        edge = (
            select(Reservation.starts_at, Reservation.id)
            .where(Reservation.tenant_id == scope.tenant_id, Reservation.id == cursor)
            .scalar_subquery()
        )
        query = query.where(order > edge if soonest else order < edge)
    keys = (Reservation.starts_at, Reservation.id)
    return list(
        scope.db.execute(query.order_by(*(keys if soonest else [key.desc() for key in keys])))
    )


def of_reservations(scope: Scope, ids: Collection[UUID]) -> dict[UUID, list[Payment]]:
    """Os lançamentos que valem, para a cópia dos dados do cliente."""
    found: dict[UUID, list[Payment]] = {reservation_id: [] for reservation_id in ids}
    for entry in scope.db.scalars(
        select(Payment)
        .where(
            Payment.tenant_id == scope.tenant_id,
            Payment.reservation_id.in_(ids),
            Payment.voided_at.is_(None),
        )
        .order_by(Payment.paid_on, Payment.id)
    ):
        found[entry.reservation_id].append(entry)
    return found
