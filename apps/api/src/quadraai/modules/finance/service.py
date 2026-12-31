"""Formas de pagamento e política de sinal. Os lançamentos chegam com as reservas."""

from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from quadraai.core.errors import invalid
from quadraai.core.scope import Scope
from quadraai.modules.finance.models import PaymentMethod, PaymentSettings
from quadraai.modules.finance.schemas import (
    UpdatePaymentMethodsInput,
    UpdatePaymentSettingsInput,
    normalize_pix_key,
)
from quadraai.modules.settings.changes import check_version, diff, edit, lock_tenant


def seed_payments(db: Session, tenant_id: UUID) -> None:
    db.add(PaymentSettings(tenant_id=tenant_id, policy="on_site"))
    db.add_all(
        PaymentMethod(
            tenant_id=tenant_id, method=method, channel="on_site", is_active=True,
            position=position,
        )
        for position, method in enumerate(("pix", "cash", "credit_card", "debit_card"))
    )  # fmt: skip


def get_settings(scope: Scope) -> PaymentSettings:
    return scope.db.scalars(
        select(PaymentSettings)
        .where(PaymentSettings.tenant_id == scope.tenant_id)
        .execution_options(populate_existing=True)
    ).one()


def deposit_cents(settings: PaymentSettings, total_cents: int) -> int:
    """Quanto a arena pede antes do jogo. O sinal fixo nunca passa do total."""
    if settings.policy == "full":
        return total_cents
    if settings.policy != "deposit" or settings.deposit_value is None:
        return 0
    if settings.deposit_type == "fixed":
        return min(settings.deposit_value, total_cents)
    return (total_cents * settings.deposit_value + 50) // 100


def list_methods(scope: Scope) -> list[PaymentMethod]:
    return list(
        scope.db.scalars(
            select(PaymentMethod)
            .where(PaymentMethod.tenant_id == scope.tenant_id, PaymentMethod.channel == "on_site")
            .order_by(PaymentMethod.position)
            .execution_options(populate_existing=True)
        )
    )


def update_methods(scope: Scope, data: UpdatePaymentMethodsInput) -> None:
    lock_tenant(scope)
    settings = get_settings(scope)
    check_version(settings.version, data.version)
    active = {item.method for item in data.methods if item.is_active}
    if settings.policy != "on_site" and "pix" not in active:
        raise invalid(methods="O sinal é pago por PIX. Mude a política antes de desativar o PIX.")

    rows = {row.method: row for row in list_methods(scope)}
    before: dict[str, Any] = {
        "order": list(rows),
        **{method: [row.is_active, row.instructions] for method, row in rows.items()},
    }
    for position, item in enumerate(data.methods):
        row = rows[item.method]
        row.is_active, row.instructions = item.is_active, item.instructions
        row.position = position
    after: dict[str, Any] = {
        "order": [item.method for item in data.methods],
        **{item.method: [item.is_active, item.instructions] for item in data.methods},
    }
    edit(
        scope, settings, {}, version=data.version, related=diff(before, after),
        action="payment_methods.updated", entity_type="payment_methods",
    )  # fmt: skip


def update_settings(scope: Scope, data: UpdatePaymentSettingsInput) -> PaymentSettings:
    lock_tenant(scope)
    settings = get_settings(scope)
    check_version(settings.version, data.version)
    values = data.model_dump(exclude={"version"})

    if data.policy == "deposit":
        if data.deposit_type is None or data.deposit_value is None:
            raise invalid(deposit_value="Informe o valor do sinal.")
        if data.deposit_type == "percent" and data.deposit_value > 99:
            raise invalid(deposit_value="Use até 99%. Para cobrar tudo, escolha o valor integral.")
    else:
        values["deposit_type"] = values["deposit_value"] = None

    if data.pix_key is None:
        values["pix_key_type"] = values["pix_holder_name"] = None
    elif data.pix_key_type is None:
        raise invalid(pix_key_type="Escolha o tipo da chave.")
    elif data.pix_holder_name is None:
        raise invalid(pix_holder_name="Informe o nome de quem recebe.")
    else:
        try:
            values["pix_key"] = normalize_pix_key(data.pix_key_type, data.pix_key)
        except ValueError as error:
            raise invalid(pix_key=str(error)) from error

    if data.policy != "on_site":
        # Sem pagamento online, a chave PIX é o único jeito de pagar antes de chegar.
        if values["pix_key"] is None:
            raise invalid(pix_key="Informe a chave PIX para receber antes da reserva.")
        if not any(row.method == "pix" and row.is_active for row in list_methods(scope)):
            raise invalid(policy="Ative o PIX nas formas de pagamento para cobrar antes.")
    elif data.require_payment_to_confirm:
        raise invalid(
            require_payment_to_confirm="Só vale quando há sinal ou pagamento integral antes."
        )
    edit(
        scope, settings, values, version=data.version,
        action="payment_settings.updated", entity_type="payment_settings",
    )  # fmt: skip
    return settings
