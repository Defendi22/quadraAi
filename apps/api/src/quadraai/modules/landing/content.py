"""Conteúdo de cada tipo de seção (PLAN.md, seção 9.5).

Uma seção ligada a dados, como quadras ou preços, só guarda título e texto. Nomes e valores vêm
da tabela de origem. Todo campo é opcional: a página usa um texto padrão quando ele falta.
"""

import re
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints

from quadraai.core.schemas import Input
from quadraai.modules.settings.validators import https_url

SectionType = Literal[
    "hero", "about", "modalities", "courts", "pricing", "facilities", "services", "gallery",
    "testimonials", "faq", "location", "contact",
]  # fmt: skip

# Aumenta quando um esquema muda de forma incompatível. Conteúdo antigo é migrado na leitura.
CONTENT_VERSION = 1

_HTML = re.compile(r"<[a-zA-Z/!?]")
_UNSAFE_LINK = re.compile(r"\]\(\s*(?!https://)|^\s*\[[^\]]+\]:\s*(?!https://)", re.MULTILINE)


def _markdown(value: str) -> str:
    """Markdown restrito: negrito, itálico, listas e links https. Sem HTML e sem imagens."""
    if _HTML.search(value):
        raise ValueError("O texto não aceita HTML.")
    if "![" in value:
        raise ValueError("Use o campo de imagens, e não uma imagem dentro do texto.")
    if _UNSAFE_LINK.search(value):
        raise ValueError("Os links precisam começar com https://.")
    return value


Title = Annotated[str, StringConstraints(min_length=1, max_length=90)]
Short = Annotated[str, StringConstraints(min_length=1, max_length=240)]
Markdown = Annotated[
    str, StringConstraints(min_length=1, max_length=4000), AfterValidator(_markdown)
]
Label = Annotated[str, StringConstraints(min_length=1, max_length=30)]


class BookButton(Input):
    action: Literal["book"]
    label: Label


class WhatsappButton(Input):
    action: Literal["whatsapp"]
    label: Label


class SectionButton(Input):
    action: Literal["section"]
    label: Label
    section: SectionType


class LinkButton(Input):
    action: Literal["link"]
    label: Label
    url: Annotated[str, StringConstraints(max_length=300), AfterValidator(https_url)]


Button = Annotated[
    BookButton | WhatsappButton | SectionButton | LinkButton, Field(discriminator="action")
]


class DataContent(Input):
    title: Title | None = None
    text: Short | None = None


class HeroContent(Input):
    title: Title | None = None
    subtitle: Short | None = None
    image_id: UUID | None = None
    primary_button: Button | None = None
    secondary_button: Button | None = None


class AboutContent(Input):
    title: Title | None = None
    body: Markdown | None = None
    image_ids: Annotated[list[UUID], Field(max_length=6)] = Field(default_factory=list)


class GalleryContent(DataContent):
    image_ids: Annotated[list[UUID], Field(max_length=30)] = Field(default_factory=list)


class PricingContent(DataContent):
    # Por exemplo: "Mensalistas têm condição especial."
    note: Short | None = None


class Testimonial(Input):
    author: Annotated[str, StringConstraints(min_length=2, max_length=60)]
    text: Annotated[str, StringConstraints(min_length=5, max_length=500)]
    detail: Annotated[str, StringConstraints(min_length=1, max_length=60)] | None = None


class TestimonialsContent(Input):
    title: Title | None = None
    items: Annotated[list[Testimonial], Field(max_length=12)] = Field(default_factory=list)


class Question(Input):
    question: Annotated[str, StringConstraints(min_length=5, max_length=160)]
    answer: Annotated[
        str, StringConstraints(min_length=1, max_length=1500), AfterValidator(_markdown)
    ]


class FaqContent(Input):
    title: Title | None = None
    items: Annotated[list[Question], Field(max_length=20)] = Field(default_factory=list)


class LocationContent(DataContent):
    show_map: bool = True


CONTENT_TYPES: dict[SectionType, type[Input]] = {
    "hero": HeroContent,
    "about": AboutContent,
    "modalities": DataContent,
    "courts": DataContent,
    "pricing": PricingContent,
    "facilities": DataContent,
    "services": DataContent,
    "gallery": GalleryContent,
    "testimonials": TestimonialsContent,
    "faq": FaqContent,
    "location": LocationContent,
    "contact": DataContent,
}
# A ordem inicial da página é a do dicionário.
SECTION_TYPES: tuple[SectionType, ...] = tuple(CONTENT_TYPES)
VARIANTS: dict[SectionType, tuple[str, ...]] = dict.fromkeys(SECTION_TYPES, ("default",))


# O título do topo é o nome da arena.
DEFAULT_TITLES: dict[SectionType, str] = {
    "hero": "",
    "about": "Sobre a arena",
    "modalities": "O que você pode jogar",
    "courts": "Nossas quadras",
    "pricing": "Preços por hora",
    "facilities": "Estrutura",
    "services": "Aulas e serviços",
    "gallery": "Fotos",
    "testimonials": "Quem joga aqui",
    "faq": "Perguntas frequentes",
    "location": "Endereço e horários",
    "contact": "Fale com a gente",
}


def image_ids(content: dict[str, Any]) -> list[UUID]:
    """Imagens citadas em um conteúdo já validado."""
    found = [content.get("image_id"), *content.get("image_ids", [])]
    return [UUID(str(item)) for item in found if item]
