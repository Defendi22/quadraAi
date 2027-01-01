from datetime import datetime
from typing import Annotated, ClassVar, Literal, Self
from uuid import UUID

from pydantic import Field, StringConstraints, model_validator

from quadraai.core.schemas import Cents, Description, Icon, Input, Name, Output, Patch
from quadraai.modules.catalog.images import MAX_BYTES

AltText = Annotated[str, StringConstraints(max_length=200)]
MediaIds = Annotated[list[UUID], Field(max_length=10)]


class OrderInput(Input):
    """A lista completa, na nova ordem."""

    ids: Annotated[list[UUID], Field(min_length=1, max_length=200)]


# Mídia ------------------------------------------------------------------------------------


class StartUploadInput(Input):
    kind: Literal["photo", "logo", "favicon"]
    mime_type: Literal["image/jpeg", "image/png", "image/webp"]
    size_bytes: Annotated[int, Field(ge=1, le=MAX_BYTES)]
    alt_text: AltText = ""

    @model_validator(mode="after")
    def _described(self) -> Self:
        if self.kind == "photo" and not self.alt_text:
            raise ValueError("Descreva a imagem para quem usa leitor de tela.")
        return self


class UpdateMediaInput(Input):
    alt_text: Annotated[str, StringConstraints(min_length=1, max_length=200)]


class VariantOutput(Output):
    url: str
    width: int
    height: int


class MediaOutput(Output):
    id: UUID
    kind: str
    status: Literal["pending", "processing", "ready", "rejected"]
    alt_text: str
    width: int | None
    height: int | None
    rejection_reason: str | None
    # Da menor para a maior. Vazia enquanto a imagem não estiver pronta.
    variants: list[VariantOutput]
    created_at: datetime


class UploadOutput(Output):
    media: MediaOutput
    # PUT com o arquivo no corpo e exatamente estes cabeçalhos.
    upload_url: str
    headers: dict[str, str]
    expires_in: int


class MediaPage(Output):
    items: list[MediaOutput]
    next_cursor: UUID | None


# Catálogos --------------------------------------------------------------------------------


class CatalogItemOutput(Output):
    id: UUID
    key: str
    name: str
    icon: str


class PlatformCatalogItemOutput(CatalogItemOutput):
    is_active: bool


class CreateCatalogItemInput(Input):
    key: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{2,40}$")]
    name: Name
    icon: Icon


class UpdateCatalogItemInput(Input):
    name: Name | None = None
    icon: Icon | None = None
    is_active: bool | None = None


class FromCatalogInput(Input):
    """Vem do catálogo, que preenche o que faltar, ou é criada do zero, com nome."""

    catalog_id: UUID | None = None
    name: Name | None = None
    description: Description | None = None
    icon: Icon | None = None

    @model_validator(mode="after")
    def _named(self) -> Self:
        if self.catalog_id is None and self.name is None:
            raise ValueError("Informe o nome ou escolha um item do catálogo.")
        return self


class CreateModalityInput(FromCatalogInput):
    media_id: UUID | None = None


class UpdateModalityInput(Patch):
    clearable = frozenset({"description", "media_id"})

    name: Name | None = None
    description: Description | None = None
    icon: Icon | None = None
    media_id: UUID | None = None
    is_active: bool | None = None


class ItemOutput(Output):
    id: UUID
    name: str
    description: str | None
    position: int
    version: int


class ModalityOutput(ItemOutput):
    catalog_id: UUID | None
    icon: str
    media_id: UUID | None
    is_active: bool


class ModalityImpactOutput(Output):
    """O que deixa de aparecer para o cliente se a modalidade for desativada."""

    courts: int
    # Quadras que ficam sem nenhuma outra modalidade ativa.
    courts_without_other: int
    pricing_rules: int
    # Continuam valendo: desativar não mexe no que já foi reservado.
    upcoming_reservations: int


class CreateFacilityInput(FromCatalogInput):
    show_on_landing: bool = True


class UpdateFacilityInput(Patch):
    clearable = frozenset({"description"})

    name: Name | None = None
    description: Description | None = None
    icon: Icon | None = None
    show_on_landing: bool | None = None
    is_active: bool | None = None


class FacilityOutput(ItemOutput):
    catalog_id: UUID | None
    icon: str
    show_on_landing: bool
    is_active: bool


# Serviços ---------------------------------------------------------------------------------

ServiceKind = Literal["class", "rental", "event", "tournament", "package", "other"]
PriceMode = Literal["fixed", "from", "on_request", "free"]
CtaAction = Literal["whatsapp", "contact"]
ServiceName = Annotated[str, StringConstraints(min_length=2, max_length=80)]


class Availability(Input):
    """Texto de vitrine, como "Terças e quintas à noite". Não gera horário reservável."""

    schema_version: ClassVar[int] = 1

    summary: Annotated[str, StringConstraints(max_length=160)] | None = None


class CreateServiceInput(Input):
    name: ServiceName
    description: Description | None = None
    kind: ServiceKind
    price_mode: PriceMode
    price_cents: Cents | None = None
    availability: Availability = Field(default_factory=Availability)
    cta_action: CtaAction = "whatsapp"
    is_active: bool = True
    media_ids: MediaIds = Field(default_factory=list)


class UpdateServiceInput(Patch):
    clearable = frozenset({"description", "price_cents"})

    name: ServiceName | None = None
    description: Description | None = None
    kind: ServiceKind | None = None
    price_mode: PriceMode | None = None
    price_cents: Cents | None = None
    availability: Availability | None = None
    cta_action: CtaAction | None = None
    is_active: bool | None = None
    media_ids: MediaIds | None = None


class ServiceOutput(ItemOutput):
    kind: ServiceKind
    price_mode: PriceMode
    price_cents: int | None
    availability: Availability
    cta_action: CtaAction
    is_active: bool
    media_ids: list[UUID]


# Quadras ----------------------------------------------------------------------------------

CourtName = Annotated[str, StringConstraints(min_length=1, max_length=60)]
CourtStatus = Literal["active", "inactive", "maintenance"]
Features = Annotated[
    list[Annotated[str, StringConstraints(min_length=2, max_length=40)]], Field(max_length=20)
]
ModalityIds = Annotated[list[UUID], Field(max_length=30)]
Capacity = Annotated[int, Field(ge=1, le=1000)]


class CreateCourtInput(Input):
    name: CourtName
    description: Description | None = None
    capacity: Capacity | None = None
    base_price_cents: Cents = 0
    status: CourtStatus = "active"
    is_covered: bool = False
    has_lighting: bool = False
    features: Features = Field(default_factory=list)
    modality_ids: ModalityIds = Field(default_factory=list)
    media_ids: MediaIds = Field(default_factory=list)


class UpdateCourtInput(Patch):
    clearable = frozenset({"description", "capacity"})

    name: CourtName | None = None
    description: Description | None = None
    capacity: Capacity | None = None
    base_price_cents: Cents | None = None
    status: CourtStatus | None = None
    is_covered: bool | None = None
    has_lighting: bool | None = None
    features: Features | None = None
    modality_ids: ModalityIds | None = None
    media_ids: MediaIds | None = None


class CourtOutput(ItemOutput):
    capacity: int | None
    base_price_cents: int
    status: CourtStatus
    is_covered: bool
    has_lighting: bool
    features: list[str]
    modality_ids: list[UUID]
    media_ids: list[UUID]
