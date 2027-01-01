import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query

from quadraai.modules.customers.models import Customer
from quadraai.modules.finance import payments, service
from quadraai.modules.finance.models import Payment
from quadraai.modules.finance.schemas import (
    AccountOutput,
    CashEntry,
    CashPage,
    CashTotals,
    CloseAccountInput,
    Due,
    DueTotalOutput,
    MethodTotalOutput,
    PaymentCustomer,
    PaymentInput,
    PaymentMethodOutput,
    PaymentMethodsOutput,
    PaymentOutput,
    PaymentSettingsOutput,
    PendingAccount,
    PendingPage,
    UpdatePaymentMethodsInput,
    UpdatePaymentSettingsInput,
    VoidPaymentInput,
)
from quadraai.modules.identity.dependencies import TenantContext, require

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["pagamentos"])

SettingsManager = Annotated[TenantContext, Depends(require("settings.manage"))]
# Quem atende precisa saber o que a arena aceita.
MethodReader = Annotated[TenantContext, Depends(require("settings.manage", "schedule.read"))]
AccountReader = Annotated[
    TenantContext,
    Depends(require("finance.read", "payments.record", "payments.refund", module=payments.MODULE)),
]
CashReader = Annotated[TenantContext, Depends(require("finance.read", module=payments.MODULE))]
Cashier = Annotated[TenantContext, Depends(require("payments.record", module=payments.MODULE))]
Refunder = Annotated[TenantContext, Depends(require("payments.refund", module=payments.MODULE))]
Voider = Annotated[
    TenantContext,
    Depends(require("payments.record", "payments.refund", module=payments.MODULE)),
]
IdempotencyKey = Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=100)]


def _methods_output(ctx: TenantContext) -> PaymentMethodsOutput:
    return PaymentMethodsOutput(
        version=service.get_settings(ctx.scope).version,
        methods=[
            PaymentMethodOutput.model_validate(row) for row in service.list_methods(ctx.scope)
        ],
    )


@router.get("/payment-methods")
def get_payment_methods(ctx: MethodReader) -> PaymentMethodsOutput:
    """Formas de pagamento aceitas no local."""
    return _methods_output(ctx)


@router.put("/payment-methods")
def update_payment_methods(
    body: UpdatePaymentMethodsInput, ctx: SettingsManager
) -> PaymentMethodsOutput:
    """Altera as quatro formas de uma vez, já na ordem."""
    service.update_methods(ctx.scope, body)
    return _methods_output(ctx)


@router.get("/payment-settings")
def get_payment_settings(ctx: SettingsManager) -> PaymentSettingsOutput:
    """Política de sinal e chave PIX."""
    return PaymentSettingsOutput.model_validate(service.get_settings(ctx.scope))


@router.put("/payment-settings")
def update_payment_settings(
    body: UpdatePaymentSettingsInput, ctx: SettingsManager
) -> PaymentSettingsOutput:
    """Altera a política de sinal e a chave PIX."""
    return PaymentSettingsOutput.model_validate(service.update_settings(ctx.scope, body))


# Conta de uma reserva ---------------------------------------------------------------------


def _payment(
    ctx: TenantContext, entry: Payment, author: str | None, voider: str | None
) -> PaymentOutput:
    return PaymentOutput(
        id=entry.id,
        kind=entry.kind,
        method=entry.method,
        amount_cents=entry.amount_cents,
        paid_on=entry.paid_on,
        created_at=entry.created_at,
        recorded_by=author,
        voided_at=entry.voided_at,
        voided_by=voider,
        void_reason=entry.void_reason,
        can_void=entry.voided_at is None
        and payments.may_void(ctx.scope, entry, ctx.membership.permissions),
    )


def _account(ctx: TenantContext, found: payments.Account) -> AccountOutput:
    row = found.reservation
    return AccountOutput(
        reservation_id=row.id,
        total_cents=row.total_cents,
        deposit_cents=row.deposit_cents,
        paid_cents=found.paid_cents,
        returned_cents=found.returned_cents,
        net_cents=found.net_cents,
        missing_cents=found.missing_cents,
        situation=found.situation,
        due=found.due,
        due_cents=found.due_cents,
        closed_at=row.account_closed_at,
        cancelled_late=payments.cancelled_late(row),
        entries=[_payment(ctx, *entry) for entry in found.entries],
    )


@router.get("/reservations/{reservation_id}/payments")
def get_account(reservation_id: UUID, ctx: AccountReader) -> AccountOutput:
    """O que foi pago e devolvido por uma reserva, e o que falta."""
    return _account(ctx, payments.account(ctx.scope, reservation_id))


@router.post("/reservations/{reservation_id}/payments", status_code=201)
def record_payment(
    reservation_id: UUID, body: PaymentInput, ctx: Cashier, idempotency_key: IdempotencyKey
) -> AccountOutput:
    """Registra um valor recebido. A mesma Idempotency-Key nunca lança duas vezes."""
    found = payments.record(ctx.scope, reservation_id, "payment", body, key=idempotency_key)
    return _account(ctx, found)


@router.post("/reservations/{reservation_id}/refunds", status_code=201)
def record_refund(
    reservation_id: UUID, body: PaymentInput, ctx: Refunder, idempotency_key: IdempotencyKey
) -> AccountOutput:
    """Registra um valor devolvido. Nunca passa do que a reserva pagou."""
    found = payments.record(ctx.scope, reservation_id, "refund", body, key=idempotency_key)
    return _account(ctx, found)


@router.post("/reservations/{reservation_id}/account")
def close_account(reservation_id: UUID, body: CloseAccountInput, ctx: Refunder) -> AccountOutput:
    """Tira a reserva das pendências sem receber nem devolver, ou traz de volta."""
    return _account(ctx, payments.close(ctx.scope, reservation_id, closed=body.closed))


@router.post("/payments/{payment_id}/void")
def void_payment(payment_id: UUID, body: VoidPaymentInput, ctx: Voider) -> AccountOutput:
    """Cancela um lançamento errado. Ele continua na lista, com o motivo."""
    found = payments.void(ctx.scope, payment_id, body.reason, ctx.membership.permissions)
    return _account(ctx, found)


# Caixa e pendências -----------------------------------------------------------------------


def _person(ctx: TenantContext, customer: Customer) -> PaymentCustomer:
    can_see = "customers.read" in ctx.membership.permissions
    return PaymentCustomer(
        id=customer.id, name=customer.name, phone=customer.phone if can_see else None
    )


FirstDay = Annotated[dt.date, Query(alias="from")]
LastDay = Annotated[dt.date, Query(alias="to")]
Limit = Annotated[int, Query(ge=1, le=100)]


@router.get("/payments")
def list_payments(
    ctx: CashReader, first: FirstDay, last: LastDay, cursor: UUID | None = None, limit: Limit = 50
) -> CashPage:
    """Lançamentos do período, do mais novo para o mais antigo, com os cancelados."""
    items = payments.list_entries(ctx.scope, first, last, cursor=cursor, limit=limit)
    return CashPage(
        items=[
            CashEntry(
                **_payment(ctx, entry, author, voider).model_dump(),
                reservation_id=reservation.id,
                reservation_code=reservation.code,
                customer=_person(ctx, customer),
            )
            for entry, author, voider, reservation, customer in items
        ],
        next_cursor=items[-1][0].id if len(items) == limit else None,
    )


@router.get("/payments/totals")
def get_cash_totals(ctx: CashReader, first: FirstDay, last: LastDay) -> CashTotals:
    """Quanto entrou e saiu no período, no total e por forma de pagamento."""
    methods = payments.totals(ctx.scope, first, last)
    received = sum(item.received_cents for item in methods)
    refunded = sum(item.refunded_cents for item in methods)
    return CashTotals(
        received_cents=received,
        refunded_cents=refunded,
        net_cents=received - refunded,
        methods=[MethodTotalOutput.model_validate(item) for item in methods],
    )


@router.get("/payments/pending")
def list_pending(
    ctx: CashReader, due: Due, cursor: UUID | None = None, limit: Limit = 50
) -> PendingPage:
    """Reservas com sinal a receber, valor a receber ou valor a devolver."""
    items = payments.pending(ctx.scope, due, cursor=cursor, limit=limit)
    return PendingPage(
        items=[
            PendingAccount(
                reservation_id=row.id,
                code=row.code,
                court_name=court_name,
                modality_name=modality_name,
                customer=_person(ctx, customer),
                starts_at=row.starts_at,
                ends_at=row.ends_at,
                status=row.status,
                total_cents=row.total_cents,
                net_cents=net,
                due_cents=due_cents,
                cancelled_late=payments.cancelled_late(row),
            )
            for row, court_name, modality_name, customer, net, due_cents in items
        ],
        next_cursor=items[-1][0].id if len(items) == limit else None,
    )


@router.get("/payments/pending/totals")
def get_pending_totals(ctx: CashReader) -> list[DueTotalOutput]:
    """Quantas reservas têm algo a resolver, e quanto isso soma."""
    return [DueTotalOutput.model_validate(item) for item in payments.pending_totals(ctx.scope)]
