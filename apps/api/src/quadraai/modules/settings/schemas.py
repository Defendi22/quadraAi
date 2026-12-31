from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal, Self
from uuid import UUID
from zoneinfo import available_timezones

from pydantic import (
    AfterValidator,
    BeforeValidator,
    EmailStr,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from quadraai.core.schemas import Input, Output
from quadraai.modules.settings import validators
from quadraai.modules.settings.setup import SetupKey


def _timezone(value: str) -> str:
    if value not in available_timezones():
        raise ValueError("Escolha um fuso horário da lista.")
    return value


Timezone = Annotated[str, AfterValidator(_timezone)]
Phone = Annotated[str, StringConstraints(max_length=30), AfterValidator(validators.phone)]
Line = Annotated[str, StringConstraints(min_length=1, max_length=120)]
Color = Annotated[
    str,
    BeforeValidator(lambda v: v.lower() if isinstance(v, str) else v),
    StringConstraints(pattern=r"^#[0-9a-f]{6}$"),
]


class SocialLinks(Input):
    instagram: str | None = None
    facebook: str | None = None
    tiktok: str | None = None
    youtube: str | None = None
    x: str | None = None

    @field_validator("*")
    @classmethod
    def _known_host(cls, value: str | None, info: object) -> str | None:
        name: str = info.field_name  # type: ignore[attr-defined]
        if value is None:
            return None
        if len(value) > 200:
            raise ValueError("O endereço está longo demais.")
        return validators.social_url(name, value)


class SettingsFields(Input):
    name: Annotated[str, Field(min_length=2, max_length=80)]
    timezone: Timezone
    legal_name: Annotated[str, Field(min_length=2, max_length=160)] | None = None
    document: Annotated[str, Field(max_length=20), AfterValidator(validators.document)] | None = (
        None
    )
    description: Annotated[str, Field(max_length=1000)] | None = None
    phone: Phone | None = None
    whatsapp: Phone | None = None
    email: Annotated[EmailStr, AfterValidator(str.lower)] | None = None
    address_line: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    district: Line | None = None
    city: Line | None = None
    state: Annotated[str, Field(pattern=r"^[A-Z]{2}$")] | None = None
    postal_code: Annotated[str, Field(pattern=r"^\d{5}-?\d{3}$")] | None = None
    latitude: Annotated[Decimal, Field(ge=-90, le=90, decimal_places=6)] | None = None
    longitude: Annotated[Decimal, Field(ge=-180, le=180, decimal_places=6)] | None = None
    social_links: SocialLinks = Field(default_factory=SocialLinks)

    @field_validator("postal_code")
    @classmethod
    def _digits(cls, value: str | None) -> str | None:
        return value.replace("-", "") if value else None

    @model_validator(mode="after")
    def _both_coordinates(self) -> Self:
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Informe latitude e longitude juntas.")
        return self


class UpdateSettingsInput(SettingsFields):
    version: Annotated[int, Field(ge=1)]


class SettingsOutput(Output):
    name: str
    timezone: str
    legal_name: str | None
    document: str | None
    description: str | None
    phone: str | None
    whatsapp: str | None
    email: str | None
    address_line: str | None
    district: str | None
    city: str | None
    state: str | None
    postal_code: str | None
    latitude: float | None
    longitude: float | None
    social_links: dict[str, str | None]
    version: int


FontKey = Literal["ibm-plex-sans", "archivo", "barlow", "manrope", "source-serif"]


class BrandingFields(Input):
    primary_color: Color
    secondary_color: Color
    font_key: FontKey
    template_key: Literal["classic"] = "classic"
    logo_media_id: UUID | None = None
    favicon_media_id: UUID | None = None


class UpdateBrandingInput(BrandingFields):
    version: Annotated[int, Field(ge=1)]


class BrandingOutput(Output):
    primary_color: str
    secondary_color: str
    # Calculadas: texto legível sobre cada cor.
    primary_text_color: str
    secondary_text_color: str
    warnings: list[str]
    font_key: FontKey
    template_key: Literal["classic"]
    logo_media_id: UUID | None
    favicon_media_id: UUID | None
    version: int


class PendingOutput(Output):
    code: str
    message: str


class ModuleOutput(Output):
    key: str
    name: str
    description: str
    depends_on: str | None
    required_by: list[str]
    available: bool
    enabled: bool
    effective: bool
    operational: bool
    pending: list[PendingOutput]


class UpdateModuleInput(Input):
    enabled: bool


class SetupStepOutput(Output):
    key: SetupKey
    done: bool


class LimitOutput(Output):
    key: str
    limit: int | None
    used: int


class SubscriptionOutput(Output):
    plan_name: str
    plan_description: str
    status: str
    contracted_price_cents: int | None
    trial_ends_at: datetime | None
    limits: list[LimitOutput]
