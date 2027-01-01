"""A página pública pronta para desenhar: textos, imagens e dados já resolvidos."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from quadraai.core.schemas import Input, Output
from quadraai.modules.landing.content import Question, Testimonial
from quadraai.modules.landing.schemas import SectionDraft
from quadraai.modules.settings.schemas import BrandingFields, FontKey


class ImageSource(Output):
    url: str
    width: int


class Image(Output):
    alt: str
    width: int
    height: int
    # Da menor para a maior.
    sources: list[ImageSource]


class Link(Output):
    label: str
    href: str


class Section(Output):
    id: UUID
    variant: str
    title: str


class DataSection(Section):
    text: str | None


class Hero(Section):
    type: Literal["hero"] = "hero"
    subtitle: str | None
    image: Image | None
    buttons: list[Link]


class About(Section):
    type: Literal["about"] = "about"
    body: str | None
    images: list[Image]


class Modality(Output):
    name: str
    description: str | None
    image: Image | None


class Modalities(DataSection):
    type: Literal["modalities"] = "modalities"
    items: list[Modality]


class CourtItem(Output):
    name: str
    description: str | None
    capacity: int | None
    is_covered: bool
    has_lighting: bool
    features: list[str]
    modalities: list[str]
    images: list[Image]


class Courts(DataSection):
    type: Literal["courts"] = "courts"
    items: list[CourtItem]


class PriceBand(Output):
    start_minute: int
    end_minute: int
    price_cents: int


class PriceGroup(Output):
    # 0 é domingo.
    weekdays: list[int]
    bands: list[PriceBand]


class PriceTable(Output):
    courts: list[str]
    # Vazia quando o preço é o mesmo para qualquer modalidade.
    modalities: list[str]
    groups: list[PriceGroup]


class Pricing(DataSection):
    type: Literal["pricing"] = "pricing"
    note: str | None
    tables: list[PriceTable]


class FacilityItem(Output):
    name: str
    description: str | None
    icon: str


class Facilities(DataSection):
    type: Literal["facilities"] = "facilities"
    items: list[FacilityItem]


class ServiceItem(Output):
    name: str
    description: str | None
    price_mode: Literal["fixed", "from", "on_request", "free"]
    price_cents: int | None
    availability: str | None
    image: Image | None
    button: Link | None


class Services(DataSection):
    type: Literal["services"] = "services"
    items: list[ServiceItem]


class Gallery(DataSection):
    type: Literal["gallery"] = "gallery"
    images: list[Image]


class Testimonials(Section):
    type: Literal["testimonials"] = "testimonials"
    items: list[Testimonial]


class Faq(Section):
    type: Literal["faq"] = "faq"
    items: list[Question]


class OpeningRange(Output):
    open_minute: int
    close_minute: int


class OpeningGroup(Output):
    weekdays: list[int]
    # Vazia nos dias em que a arena não abre.
    ranges: list[OpeningRange]


class Location(DataSection):
    type: Literal["location"] = "location"
    address: list[str]
    map_url: str | None
    hours: list[OpeningGroup]


class Channel(Link):
    kind: Literal["whatsapp", "phone", "email", "social"]


class Contact(DataSection):
    type: Literal["contact"] = "contact"
    channels: list[Channel]


PageSection = Annotated[
    Hero | About | Modalities | Courts | Pricing | Facilities | Services | Gallery | Testimonials
    | Faq | Location | Contact,
    Field(discriminator="type"),
]  # fmt: skip


class Theme(Output):
    primary_color: str
    primary_text_color: str
    secondary_color: str
    secondary_text_color: str
    font_key: FontKey
    logo: Image | None
    favicon: Image | None


class PageSeo(Output):
    """O que a arena escreveu ou, na falta, o texto automático."""

    title: str
    description: str
    image: Image | None


class Business(Output):
    """Endereço, telefone e horários em partes, para os dados estruturados."""

    street: str | None
    city: str | None
    state: str | None
    postal_code: str | None
    latitude: float | None
    longitude: float | None
    phone: str | None
    hours: list[OpeningGroup]
    # Redes sociais.
    links: list[str]


class Page(Output):
    name: str
    # Nulo quando a arena não recebe reservas pela página.
    booking_url: str | None
    theme: Theme
    seo: PageSeo
    business: Business
    sections: list[PageSection]


class PublicSiteOutput(Output):
    name: str
    slug: str
    is_published: bool
    canonical_url: str
    is_canonical_host: bool
    # Nula antes da publicação e nos endereços que só redirecionam.
    page: Page | None


class PublicationOutput(Output):
    # Nulo com a página fora do ar.
    published_at: datetime | None


class HiddenSection(Output):
    id: UUID
    reason: Literal["disabled", "empty"]


class PreviewInput(Input):
    """O que a pessoa está editando e ainda não salvou. Sem nada, mostra o que está salvo."""

    section: SectionDraft | None = None
    branding: BrandingFields | None = None


class PreviewOutput(Output):
    page: Page
    # Por que cada seção fora da página não aparece.
    hidden: list[HiddenSection]
    color_warnings: list[str]
