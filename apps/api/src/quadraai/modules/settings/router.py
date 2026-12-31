from typing import Annotated, cast

from fastapi import APIRouter, Depends

from quadraai.modules.identity.dependencies import TenantContext, member, require
from quadraai.modules.settings import service, validators
from quadraai.modules.settings.models import TenantBranding
from quadraai.modules.settings.schemas import (
    BrandingOutput,
    FontKey,
    ModuleOutput,
    SettingsOutput,
    SetupStepOutput,
    SubscriptionOutput,
    UpdateBrandingInput,
    UpdateModuleInput,
    UpdateSettingsInput,
)

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["configurações"])

SettingsManager = Annotated[TenantContext, Depends(require("settings.manage"))]
LandingManager = Annotated[TenantContext, Depends(require("landing.manage"))]
ModuleManager = Annotated[TenantContext, Depends(require("modules.manage"))]


def _settings_output(ctx: TenantContext) -> SettingsOutput:
    tenant, settings = service.get_settings(ctx.scope)
    fields = SettingsOutput.model_fields
    values = {name: getattr(settings, name) for name in fields if hasattr(settings, name)}
    return SettingsOutput(
        **values
        | {name: getattr(tenant, name) for name in ("name", "timezone", "legal_name", "document")}
    )


@router.get("/settings")
def get_settings(ctx: SettingsManager) -> SettingsOutput:
    """Dados cadastrais, contato e endereço da arena."""
    return _settings_output(ctx)


@router.put("/settings")
def update_settings(body: UpdateSettingsInput, ctx: SettingsManager) -> SettingsOutput:
    """Troca os dados da arena."""
    service.update_settings(ctx.scope, body)
    return _settings_output(ctx)


def _branding_output(branding: TenantBranding) -> BrandingOutput:
    primary, secondary = branding.primary_color, branding.secondary_color
    return BrandingOutput(
        primary_color=primary,
        secondary_color=secondary,
        primary_text_color=validators.text_on(primary),
        secondary_text_color=validators.text_on(secondary),
        warnings=validators.color_warnings(primary, secondary),
        font_key=cast(FontKey, branding.font_key),
        template_key="classic",
        logo_media_id=branding.logo_media_id,
        favicon_media_id=branding.favicon_media_id,
        version=branding.version,
    )


@router.get("/branding")
def get_branding(ctx: LandingManager) -> BrandingOutput:
    """Cores, fonte, logotipo e avisos de contraste."""
    return _branding_output(service.get_branding(ctx.scope))


@router.put("/branding")
def update_branding(body: UpdateBrandingInput, ctx: LandingManager) -> BrandingOutput:
    """Altera a identidade visual."""
    return _branding_output(service.update_branding(ctx.scope, body))


@router.get("/modules")
def list_modules(ctx: ModuleManager) -> list[ModuleOutput]:
    """Módulos com disponível, ativado, operacional e o que falta em cada um."""
    return [ModuleOutput.model_validate(module) for module in service.list_modules(ctx.scope)]


@router.put("/modules/{module_key}")
def update_module(module_key: str, body: UpdateModuleInput, ctx: ModuleManager) -> ModuleOutput:
    """Ativa ou desativa um módulo disponível."""
    return ModuleOutput.model_validate(service.set_module(ctx.scope, module_key, body.enabled))


@router.get("/setup")
def list_setup(ctx: Annotated[TenantContext, Depends(member())]) -> list[SetupStepOutput]:
    """Checklist inicial, só com os passos que a função da pessoa permite fazer."""
    steps = service.list_setup(ctx.scope, ctx.membership.permissions)
    return [SetupStepOutput.model_validate(step) for step in steps]


@router.get("/subscription")
def get_subscription(
    ctx: Annotated[TenantContext, Depends(require("billing.manage"))],
) -> SubscriptionOutput:
    """Plano, situação da assinatura e uso dos limites."""
    return SubscriptionOutput.model_validate(service.get_subscription(ctx.scope))
