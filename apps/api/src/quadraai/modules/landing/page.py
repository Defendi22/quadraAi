"""Monta a página pública a partir do que está salvo (PLAN.md, seção 8.5).

Uma seção só entra na página se estiver ligada e tiver o que mostrar. O resto fica aqui no
servidor e nunca chega ao navegador.
"""

from collections.abc import Mapping, Sequence, Set
from typing import Any, cast
from urllib.parse import quote
from uuid import UUID

from quadraai.core import storage
from quadraai.core.errors import not_found
from quadraai.core.scope import Scope
from quadraai.modules.catalog import media
from quadraai.modules.catalog import service as catalog
from quadraai.modules.landing import page_schemas as page
from quadraai.modules.landing import service, week
from quadraai.modules.landing.content import (
    CONTENT_TYPES,
    DEFAULT_TITLES,
    AboutContent,
    BookButton,
    Button,
    FaqContent,
    GalleryContent,
    HeroContent,
    LocationContent,
    PricingContent,
    SectionButton,
    SectionType,
    TestimonialsContent,
    WhatsappButton,
    image_ids,
)
from quadraai.modules.landing.models import LandingSection
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.settings import entitlements, validators
from quadraai.modules.settings import service as settings
from quadraai.modules.settings.schemas import BrandingFields

_BOOKING_PATH = "/reservar"
_SOCIAL_NAMES = {
    "instagram": "Instagram", "facebook": "Facebook", "tiktok": "TikTok", "youtube": "YouTube",
    "x": "X",
}  # fmt: skip


def published(scope: Scope) -> page.Page:
    """A página no ar: só o que está salvo."""
    rows = service.list_sections(scope)
    look = BrandingFields.model_validate(
        settings.get_branding(scope), from_attributes=True, extra="ignore"
    )
    builder = _Builder(scope, look, [row.content for row in rows if row.enabled])
    return builder.build(
        rows, {row.id: row.content for row in rows}, {row.id for row in rows if row.enabled}
    )


def preview(scope: Scope, draft: page.PreviewInput) -> page.PreviewOutput:
    """A página como ficaria com o rascunho. Valida como ao salvar, mas não grava nada."""
    rows = service.list_sections(scope)
    contents = {row.id: row.content for row in rows}
    enabled = {row.id for row in rows if row.enabled}
    if edited := draft.section:
        kind = next((row.type for row in rows if row.id == edited.id), None)
        if kind is None:
            raise not_found()
        if edited.enabled is not None:
            (enabled.add if edited.enabled else enabled.discard)(edited.id)
        if edited.content is not None:
            content = service.valid_content(cast(SectionType, kind), edited.content)
            media.require_ready(scope, {"content.image_ids": image_ids(content)})
            contents[edited.id] = content
    if draft.branding:
        settings.check_branding(scope, draft.branding)

    look = draft.branding or BrandingFields.model_validate(
        settings.get_branding(scope), from_attributes=True, extra="ignore"
    )
    builder = _Builder(scope, look, [contents[item] for item in enabled])
    found = builder.build(rows, contents, enabled)
    shown = {section.id for section in found.sections}
    return page.PreviewOutput(
        page=found,
        hidden=[
            page.HiddenSection(id=row.id, reason="empty" if row.id in enabled else "disabled")
            for row in rows
            if row.id not in shown
        ],
        color_warnings=validators.color_warnings(look.primary_color, look.secondary_color),
    )


def _join(names: Sequence[str]) -> str:
    """Beach Tennis, Padel e Vôlei."""
    return " e ".join([", ".join(names[:-1]), names[-1]] if len(names) > 1 else names)


class _Builder:
    """Lê cada tabela uma vez e converte o que está salvo no que a página desenha."""

    def __init__(
        self, scope: Scope, look: BrandingFields, contents: Sequence[dict[str, Any]]
    ) -> None:
        self.scope, self.look = scope, look
        self.tenant, self.arena = settings.get_settings(scope)
        self.modalities = [m for m in catalog.list_modalities(scope) if m.is_active]
        self.courts = [view for view in catalog.list_courts(scope) if view[0].status == "active"]
        self.facilities = [
            f for f in catalog.list_facilities(scope) if f.is_active and f.show_on_landing
        ]
        self.services = [view for view in catalog.list_services(scope) if view[0].is_active]
        self.tables = self._price_tables()
        self.hours = scheduling.list_weeks(scope)[None][1]
        # Ligado e com o que precisa: um botão que leva a uma agenda vazia só atrapalha.
        booking = entitlements.module_states(scope.db, scope.tenant_id)["online_booking"]
        self.booking_path = _BOOKING_PATH if booking.operational else None
        self.channels = self._channels()
        self.address = self._address()
        wanted: list[UUID | None] = [
            look.logo_media_id, look.favicon_media_id, self.arena.seo_image_id,
            *(m.media_id for m in self.modalities),
        ]  # fmt: skip
        for ids in (
            *(image_ids(content) for content in contents),
            *(images for _, _, images in self.courts),
            *(images for _, images in self.services),
        ):
            wanted.extend(ids)
        self.photos = media.find_ready(scope, {item for item in wanted if item})

    # Partes ---------------------------------------------------------------------------------

    def _image(self, media_id: UUID | None) -> page.Image | None:
        asset = self.photos.get(media_id) if media_id else None
        if asset is None or not asset.variants:
            return None
        return page.Image(
            alt=asset.alt_text or self.tenant.name,
            width=asset.variants[-1]["width"],
            height=asset.variants[-1]["height"],
            sources=[
                page.ImageSource(url=storage.media_url(item["key"]), width=item["width"])
                for item in asset.variants
            ],
        )

    def _images(self, ids: Sequence[UUID]) -> list[page.Image]:
        return [image for item in ids if (image := self._image(item))]

    def _whatsapp(self, message: str) -> str | None:
        number = self.arena.whatsapp
        return validators.whatsapp_url(number, message) if number else None

    def _channels(self) -> list[page.Channel]:
        found: list[page.Channel] = []
        arena = self.arena
        if href := self._whatsapp(f"Olá! Vim pela página da {self.tenant.name}."):
            label = validators.phone_label(arena.whatsapp or "")
            found.append(page.Channel(kind="whatsapp", label=label, href=href))
        if arena.phone and arena.phone != arena.whatsapp:
            label = validators.phone_label(arena.phone)
            found.append(page.Channel(kind="phone", label=label, href=f"tel:{arena.phone}"))
        if arena.email:
            found.append(
                page.Channel(kind="email", label=arena.email, href=f"mailto:{arena.email}")
            )
        found += [
            page.Channel(kind="social", label=label, href=arena.social_links[name])
            for name, label in _SOCIAL_NAMES.items()
            if arena.social_links.get(name)
        ]
        return found

    def _address(self) -> list[str]:
        arena = self.arena
        if not arena.address_line:
            return []
        city = "/".join(part for part in (arena.city, arena.state) if part)
        area = ", ".join(part for part in (arena.district, city) if part)
        code = arena.postal_code
        lines = [arena.address_line, area, f"CEP {code[:5]}-{code[5:]}" if code else ""]
        return [line for line in lines if line]

    def _map_url(self) -> str | None:
        arena = self.arena
        if arena.latitude is not None and arena.longitude is not None:
            query = f"{arena.latitude},{arena.longitude}"
        elif self.address:
            query = ", ".join([self.tenant.name, *self.address])
        else:
            return None
        return f"https://www.google.com/maps/search/?api=1&query={quote(query)}"

    def _price_tables(self) -> list[page.PriceTable]:
        """Quadras com os mesmos preços dividem uma tabela."""
        names = {m.id: m.name for m in self.modalities}
        prices = scheduling.typical_prices(
            self.scope, {court.id: court.base_price_cents for court, _, _ in self.courts}
        )

        def groups(court_id: UUID, modality_id: UUID | None) -> Any:
            days = prices.get((court_id, modality_id), prices[court_id, None])
            bands = {
                day: week.bands(
                    week.Band(s.start_minute, s.end_minute, s.price_cents) for s in segments
                )
                for day, segments in days.items()
            }
            return tuple(week.group_days({day: found for day, found in bands.items() if found}))

        tables: dict[tuple[Any, tuple[str, ...]], list[str]] = {}
        for court, modality_ids, _ in self.courts:
            by_price: dict[Any, list[str]] = {}
            offered: list[UUID | None] = [m for m in names if m in modality_ids]
            for modality_id in offered or [None]:
                label = [names[modality_id]] if modality_id else []
                by_price.setdefault(groups(court.id, modality_id), []).extend(label)
            for found, modalities in by_price.items():
                if found:
                    key = (found, tuple(modalities) if len(by_price) > 1 else ())
                    tables.setdefault(key, []).append(court.name)
        return [
            page.PriceTable(
                courts=courts,
                modalities=list(modalities),
                groups=[
                    page.PriceGroup(
                        weekdays=list(days),
                        bands=[page.PriceBand(**band._asdict()) for band in bands],
                    )
                    for days, bands in found
                ],
            )
            for (found, modalities), courts in tables.items()
        ]

    def _opening(self) -> list[page.OpeningGroup]:
        if not any(self.hours.values()):
            return []
        return [
            page.OpeningGroup(
                weekdays=list(days),
                ranges=[
                    page.OpeningRange(open_minute=r.open_minute, close_minute=r.close_minute)
                    for r in ranges
                ],
            )
            for days, ranges in week.group_days({day: self.hours.get(day, ()) for day in range(7)})
        ]

    # Botões ---------------------------------------------------------------------------------

    def _button(self, button: Button | None, shown: set[SectionType]) -> page.Link | None:
        """Um botão que não teria para onde levar não aparece."""
        href: str | None
        match button:
            case None:
                return None
            case BookButton():
                href = self.booking_path
            case WhatsappButton():
                href = self._whatsapp(f"Olá! Vim pela página da {self.tenant.name}.")
            case SectionButton():
                href = f"#{button.section}" if button.section in shown else None
            case _:
                href = button.url
        return page.Link(label=button.label, href=href) if href else None

    def _hero_buttons(self, content: HeroContent, shown: set[SectionType]) -> list[page.Link]:
        # Sem escolha da arena, o principal é a ação mais direta que existir.
        options: Mapping[bool, Button] = {
            True: BookButton(action="book", label="Reservar horário"),
            False: WhatsappButton(action="whatsapp", label="Chamar no WhatsApp"),
        }
        primary = content.primary_button or options[self.booking_path is not None]
        found = [self._button(item, shown) for item in (primary, content.secondary_button)]
        return [item for item in found if item]

    def _service_button(self, name: str, action: str, shown: set[SectionType]) -> page.Link | None:
        href = self._whatsapp(f"Olá! Quero saber mais sobre {name}.")
        if action == "whatsapp" and href:
            return page.Link(label="Perguntar no WhatsApp", href=href)
        if "contact" in shown:
            return page.Link(label="Falar com a arena", href="#contact")
        return None

    # Seções ---------------------------------------------------------------------------------

    def has_content(self, kind: SectionType, content: dict[str, Any]) -> bool:
        match kind:
            case "hero":
                return True
            case "about":
                images = self._images(image_ids(content))
                return bool(content.get("body") or images or self.arena.description)
            case "gallery":
                return bool(self._images(image_ids(content)))
            case "testimonials" | "faq":
                return bool(content.get("items"))
            case "modalities":
                return bool(self.modalities)
            case "courts":
                return bool(self.courts)
            case "pricing":
                return bool(self.tables)
            case "facilities":
                return bool(self.facilities)
            case "services":
                return bool(self.services)
            case "location":
                return bool(self.address or self._opening())
            case "contact":
                return bool(self.channels)

    def section(
        self, section_id: UUID, variant: str, kind: SectionType, saved: dict[str, Any],
        shown: set[SectionType],
    ) -> page.PageSection:  # fmt: skip
        content = CONTENT_TYPES[kind].model_validate(saved)
        title = getattr(content, "title", None) or DEFAULT_TITLES[kind] or self.tenant.name
        base: dict[str, Any] = {"id": section_id, "variant": variant, "title": title}
        match content:
            case HeroContent():
                return page.Hero(
                    **base,
                    subtitle=content.subtitle or self._summary(),
                    image=self._image(content.image_id),
                    buttons=self._hero_buttons(content, shown),
                )
            case AboutContent():
                body = content.body or self.arena.description
                return page.About(**base, body=body, images=self._images(content.image_ids))
            case TestimonialsContent():
                return page.Testimonials(**base, items=content.items)
            case FaqContent():
                return page.Faq(**base, items=content.items)
        base["text"] = getattr(content, "text", None)
        match content:
            case GalleryContent():
                return page.Gallery(**base, images=self._images(content.image_ids))
            case PricingContent():
                return page.Pricing(**base, note=content.note, tables=self.tables)
            case LocationContent():
                url = self._map_url() if content.show_map else None
                return page.Location(
                    **base, address=self.address, map_url=url, hours=self._opening()
                )
        return self._list_section(kind, base, shown)

    def _list_section(
        self, kind: SectionType, base: dict[str, Any], shown: set[SectionType]
    ) -> page.PageSection:
        if kind == "modalities":
            return page.Modalities(
                **base,
                items=[
                    page.Modality(
                        name=m.name, description=m.description, image=self._image(m.media_id)
                    )
                    for m in self.modalities
                ],
            )
        if kind == "courts":
            return page.Courts(
                **base,
                items=[
                    page.CourtItem(
                        name=court.name,
                        description=court.description,
                        capacity=court.capacity,
                        is_covered=court.is_covered,
                        has_lighting=court.has_lighting,
                        features=court.features,
                        modalities=[m.name for m in self.modalities if m.id in modality_ids],
                        images=self._images(images),
                    )
                    for court, modality_ids, images in self.courts
                ],
            )
        if kind == "facilities":
            return page.Facilities(
                **base,
                items=[page.FacilityItem.model_validate(item) for item in self.facilities],
            )
        if kind == "services":
            return page.Services(
                **base,
                items=[
                    page.ServiceItem(
                        name=item.name,
                        description=item.description,
                        price_mode=cast(Any, item.price_mode),
                        price_cents=item.price_cents,
                        availability=item.availability.get("summary"),
                        image=next(iter(self._images(images)), None),
                        button=self._service_button(item.name, item.cta_action, shown),
                    )
                    for item, images in self.services
                ],
            )
        return page.Contact(**base, channels=self.channels)

    # Página ---------------------------------------------------------------------------------

    def _summary(self) -> str | None:
        """Beach Tennis e Padel em Campinas."""
        names = [m.name for m in self.modalities]
        if not names:
            return None
        listed = _join(names if len(names) <= 3 else [*names[:3], "mais"])
        return f"{listed} em {self.arena.city}" if self.arena.city else listed

    def _seo(self) -> page.PageSeo:
        name, summary = self.tenant.name, self._summary()
        title = f"{name}: {summary}" if summary else name
        about = " ".join((self.arena.description or "").split())
        if len(about) > 170:
            about = about[:169].rsplit(" ", 1)[0] + "…"
        return page.PageSeo(
            title=self.arena.seo_title or (title if len(title) <= 70 else name),
            description=self.arena.seo_description
            or about
            or f"Conheça as quadras, os preços e os horários da {name}.",
            image=self._image(self.arena.seo_image_id),
        )

    def _business(self, shown: set[SectionType]) -> page.Business:
        """Dados estruturados para buscadores, só com o que a página também mostra."""
        arena = self.arena
        contact, located = "contact" in shown, "location" in shown
        address = located and bool(self.address)
        mapped = located and arena.latitude is not None and arena.longitude is not None
        return page.Business(
            street=arena.address_line if address else None,
            city=arena.city if address else None,
            state=arena.state if address else None,
            postal_code=arena.postal_code if address else None,
            latitude=float(arena.latitude or 0) if mapped else None,
            longitude=float(arena.longitude or 0) if mapped else None,
            phone=(arena.phone or arena.whatsapp) if contact else None,
            hours=self._opening() if located else [],
            links=[c.href for c in self.channels if c.kind == "social"] if contact else [],
        )

    def build(
        self, rows: Sequence[LandingSection], contents: Mapping[UUID, dict[str, Any]],
        enabled: Set[UUID],
    ) -> page.Page:  # fmt: skip
        # Os botões só levam a seções que estão na página, então ela é decidida antes.
        visible = [
            (row, cast(SectionType, row.type))
            for row in rows
            if row.id in enabled and self.has_content(cast(SectionType, row.type), contents[row.id])
        ]
        shown = {kind for _, kind in visible}
        look = self.look
        return page.Page(
            name=self.tenant.name,
            booking_url=self.booking_path,
            theme=page.Theme(
                primary_color=look.primary_color,
                primary_text_color=validators.text_on(look.primary_color),
                secondary_color=look.secondary_color,
                secondary_text_color=validators.text_on(look.secondary_color),
                font_key=look.font_key,
                logo=self._image(look.logo_media_id),
                favicon=self._image(look.favicon_media_id),
            ),
            seo=self._seo(),
            business=self._business(shown),
            sections=[
                self.section(row.id, row.variant, kind, contents[row.id], shown)
                for row, kind in visible
            ],
        )
