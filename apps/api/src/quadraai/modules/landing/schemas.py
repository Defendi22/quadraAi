from typing import Annotated, Any
from uuid import UUID

from pydantic import Field, StringConstraints

from quadraai.core.schemas import Input, Output, Patch
from quadraai.modules.landing.content import (
    AboutContent,
    DataContent,
    FaqContent,
    GalleryContent,
    HeroContent,
    LocationContent,
    PricingContent,
    SectionType,
    TestimonialsContent,
)


class UpdateSectionInput(Patch):
    enabled: bool | None = None
    variant: Annotated[str, StringConstraints(max_length=40)] | None = None
    # O esquema depende do tipo da seção, então a validação acontece no serviço.
    content: dict[str, Any] | None = None


class SectionDraft(Input):
    id: UUID
    enabled: bool | None = None
    content: dict[str, Any] | None = None


class SectionOrderInput(Input):
    ids: Annotated[list[UUID], Field(min_length=1, max_length=50)]


class SectionOutput(Output):
    id: UUID
    type: SectionType
    # Usado na página quando a arena não escreve um.
    default_title: str
    enabled: bool
    position: int
    variant: str
    variants: list[str]
    content: dict[str, Any]
    version: int


class SectionContents(Output):
    """Formato de content para cada tipo. Existe para os tipos chegarem ao frontend."""

    hero: HeroContent
    about: AboutContent
    modalities: DataContent
    courts: DataContent
    pricing: PricingContent
    facilities: DataContent
    services: DataContent
    gallery: GalleryContent
    testimonials: TestimonialsContent
    faq: FaqContent
    location: LocationContent
    contact: DataContent


class SectionsOutput(Output):
    items: list[SectionOutput]
    defaults: SectionContents


class SeoFields(Input):
    seo_title: Annotated[str, StringConstraints(min_length=1, max_length=70)] | None = None
    seo_description: Annotated[str, StringConstraints(min_length=1, max_length=170)] | None = None
    seo_image_id: UUID | None = None


class UpdateSeoInput(SeoFields):
    version: Annotated[int, Field(ge=1)]


class SeoOutput(Output):
    seo_title: str | None
    seo_description: str | None
    seo_image_id: UUID | None
    version: int
