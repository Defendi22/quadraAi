from typing import Annotated

from fastapi import APIRouter, Depends

from quadraai.modules.finance import service
from quadraai.modules.finance.schemas import (
    PaymentMethodOutput,
    PaymentMethodsOutput,
    PaymentSettingsOutput,
    UpdatePaymentMethodsInput,
    UpdatePaymentSettingsInput,
)
from quadraai.modules.identity.dependencies import TenantContext, require

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["pagamentos"])

SettingsManager = Annotated[TenantContext, Depends(require("settings.manage"))]
# Quem atende precisa saber o que a arena aceita.
MethodReader = Annotated[TenantContext, Depends(require("settings.manage", "schedule.read"))]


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
