"""A página pública montada pelo servidor e a prévia do que ainda não foi salvo."""

from typing import Any

from .test_isolation import snapshot
from .test_landing_and_payments import save, section
from .test_reservations import create_venue
from .world import Panel, World

CONTACT = {
    "name": "Arena Sol", "timezone": "America/Sao_Paulo", "whatsapp": "(19) 98765-4321",
    "address_line": "Rua das Quadras, 100", "district": "Cambuí", "city": "Campinas",
    "state": "SP", "postal_code": "13025-000",
    "social_links": {"instagram": "https://instagram.com/arenasol"},
}  # fmt: skip
NIGHT = {
    "name": "Noite", "weekdays": [1, 2, 3, 4, 5], "start_minute": 1080, "end_minute": 1320,
    "price_cents": 12000,
}  # fmt: skip


def preview(panel: Panel, **draft: Any) -> Any:
    return panel.ok("POST", "/landing/preview", draft)


def shown(found: Any, kind: str) -> Any:
    return next((s for s in found["page"]["sections"] if s["type"] == kind), None)


def reason(panel: Panel, found: Any, kind: str) -> str | None:
    wanted = section(panel, kind)["id"]
    return next((h["reason"] for h in found["hidden"] if h["id"] == wanted), None)


def ready_photo(world: World, panel: Panel, kind: str = "photo") -> str:
    media_id = world.media(panel.arena, kind)
    world.execute(
        "UPDATE media_assets SET variants = CAST(:v AS jsonb) WHERE id = :id",
        id=media_id,
        v='[{"key": "a/480.webp", "width": 480, "height": 320}]',
    )
    return media_id


def test_new_arena_shows_only_what_has_content(world: World) -> None:
    panel = world.panel()
    found = preview(panel)
    # O topo usa o nome, e os horários iniciais já existem.
    assert [s["type"] for s in found["page"]["sections"]] == ["hero", "location"]
    assert found["page"]["sections"][0]["title"] == "Arena Teste"
    assert {h["reason"] for h in found["hidden"]} == {"empty"}
    assert len(found["hidden"]) == 10
    hours = shown(found, "location")["hours"]
    assert [g["weekdays"] for g in hours] == [[1, 2, 3, 4, 5, 6, 0]]


def test_page_reads_the_data_from_its_source(world: World) -> None:
    panel = world.panel()
    panel.ok("PUT", "/settings", CONTACT | {"version": 1})
    padel = panel.ok("POST", "/modalities", {"name": "Padel"})
    photo = ready_photo(world, panel)
    court = {"name": "Quadra 1", "modality_ids": [padel["id"]], "media_ids": [photo]}
    panel.ok("POST", "/courts", court | {"base_price_cents": 9000})
    panel.ok("POST", "/courts", {"name": "Quadra 2", "base_price_cents": 9000})
    panel.ok("POST", "/courts", {"name": "Reforma", "status": "maintenance"})
    panel.ok("POST", "/pricing-rules", NIGHT)
    lesson = {"name": "Aula de padel", "kind": "class", "price_mode": "from", "price_cents": 8000}
    panel.ok("POST", "/services", lesson)
    panel.ok("POST", "/facilities", {"name": "Vestiário"})
    panel.ok("POST", "/facilities", {"name": "Depósito", "show_on_landing": False})

    found = preview(panel)
    assert found["page"]["name"] == "Arena Sol"
    assert shown(found, "hero")["subtitle"] == "Padel em Campinas"
    assert found["page"]["seo"]["title"] == "Arena Sol: Padel em Campinas"
    courts = shown(found, "courts")["items"]
    assert [(c["name"], c["modalities"], len(c["images"])) for c in courts] == [
        ("Quadra 1", ["Padel"], 1), ("Quadra 2", [], 0),
    ]  # fmt: skip
    assert courts[0]["images"][0]["alt"] == "Quadra"
    assert [f["name"] for f in shown(found, "facilities")["items"]] == ["Vestiário"]
    service = shown(found, "services")["items"][0]
    assert service["price_cents"] == 8000
    assert service["button"]["href"].startswith("https://wa.me/5519987654321?text=")

    # As duas quadras cobram igual, então dividem a tabela.
    tables = shown(found, "pricing")["tables"]
    assert len(tables) == 1 and tables[0]["courts"] == ["Quadra 1", "Quadra 2"]
    day, night = (480, 1080, 9000), (1080, 1320, 12000)
    assert [
        (g["weekdays"], [tuple(b.values()) for b in g["bands"]]) for g in tables[0]["groups"]
    ] == [([1, 2, 3, 4, 5], [day, night]), ([6, 0], [(480, 1320, 9000)])]

    place = shown(found, "location")
    assert place["address"] == ["Rua das Quadras, 100", "Cambuí, Campinas/SP", "CEP 13025-000"]
    assert place["map_url"].startswith("https://www.google.com/maps/")
    channels = shown(found, "contact")["channels"]
    assert [(c["kind"], c["label"]) for c in channels] == [
        ("whatsapp", "(19) 98765-4321"), ("social", "Instagram"),
    ]  # fmt: skip


def test_modality_with_its_own_price_gets_its_own_table(world: World) -> None:
    panel = world.panel()
    beach, padel = (panel.ok("POST", "/modalities", {"name": n})["id"] for n in ("Beach", "Padel"))
    court = {"name": "Central", "modality_ids": [beach, padel], "base_price_cents": 9000}
    panel.ok("POST", "/courts", court)
    rule = NIGHT | {"modality_id": padel, "weekdays": list(range(7))}
    panel.ok("POST", "/pricing-rules", rule)
    tables = shown(preview(panel), "pricing")["tables"]
    assert [(t["modalities"], len(t["groups"][0]["bands"])) for t in tables] == [
        (["Beach"], 1), (["Padel"], 2),
    ]  # fmt: skip


def test_court_follows_its_own_week_and_unpriced_court_is_left_out(world: World) -> None:
    panel = world.panel()
    panel.ok("POST", "/courts", {"name": "Sem preço"})
    assert reason(panel, preview(panel), "pricing") == "empty"
    own = panel.ok("POST", "/courts", {"name": "Só sábado", "base_price_cents": 7000})["id"]
    week = [{"weekday": 6, "open_minute": 840, "close_minute": 1500}]
    panel.ok("PUT", f"/operating-hours/courts/{own}", {"version": 0, "ranges": week})
    (table,) = shown(preview(panel), "pricing")["tables"]
    assert table["courts"] == ["Só sábado"]
    band = {"start_minute": 840, "end_minute": 1500, "price_cents": 7000}
    assert table["groups"] == [{"weekdays": [6], "bands": [band]}]


def test_draft_changes_the_preview_and_nothing_else(world: World) -> None:
    panel = world.panel()
    faq = section(panel, "faq")
    items = [{"question": "Tem vestiário?", "answer": "Sim."}]
    logo = ready_photo(world, panel, "logo")
    look = {"primary_color": "#ffee00", "secondary_color": "#112233", "font_key": "barlow"}
    before = snapshot(world, panel.arena.id)
    found = preview(
        panel,
        section={"id": faq["id"], "content": {"items": items}},
        branding=look | {"logo_media_id": logo},
    )
    assert shown(found, "faq")["items"] == items
    assert shown(found, "faq")["title"] == faq["default_title"] == "Perguntas frequentes"
    theme = found["page"]["theme"]
    assert (theme["primary_text_color"], theme["secondary_text_color"]) == ("#000000", "#ffffff")
    assert theme["logo"]["alt"] == "Quadra" and theme["font_key"] == "barlow"
    assert len(found["color_warnings"]) == 1
    assert snapshot(world, panel.arena.id) == before
    assert shown(preview(panel), "faq") is None


def test_draft_is_validated_like_a_save(world: World) -> None:
    panel = world.panel(world.alpha)
    faq = section(panel, "faq")["id"]

    def refused(**draft: Any) -> tuple[int, list[str]]:
        status, _, fields = panel.error("POST", "/landing/preview", draft)
        return status, list(fields)

    html = {"items": [{"question": "Tem vestiário?", "answer": "<b>Sim</b>"}]}
    assert refused(section={"id": faq, "content": html}) == (422, ["content.items.0.answer"])
    photo = world.media(panel.arena)
    look = {"primary_color": "#ffee00", "secondary_color": "#112233", "font_key": "barlow"}
    assert refused(branding=look | {"logo_media_id": photo}) == (422, ["logo_media_id"])


def test_disabled_section_never_leaves_the_server(world: World) -> None:
    panel = world.panel()
    items = [{"question": "Tem vestiário?", "answer": "Segredo da casa."}]
    save(panel, "faq", {"items": items})
    row = section(panel, "faq")
    panel.ok("PATCH", f"/landing/sections/{row['id']}", {"version": 2, "enabled": False})
    found = preview(panel)
    assert reason(panel, found, "faq") == "disabled"
    assert "Segredo" not in str(found)
    # Quem está editando uma seção desligada consegue vê-la.
    assert shown(preview(panel, section={"id": row["id"], "enabled": True}), "faq")


def test_button_without_a_destination_is_left_out(world: World) -> None:
    panel = world.panel()
    # Sem WhatsApp cadastrado e sem quadras, nenhum dos dois levaria a lugar algum.
    save(panel, "hero", {
        "primary_button": {"action": "whatsapp", "label": "Chamar"},
        "secondary_button": {"action": "section", "label": "Quadras", "section": "courts"},
    })  # fmt: skip
    assert shown(preview(panel), "hero")["buttons"] == []
    panel.ok("POST", "/courts", {"name": "Quadra 1"})
    assert shown(preview(panel), "hero")["buttons"] == [{"label": "Quadras", "href": "#courts"}]


def test_booking_button_waits_for_something_to_book(world: World) -> None:
    panel = world.panel()
    panel.ok("PUT", "/modules/online_booking", {"enabled": True})
    panel.ok("PUT", "/settings", CONTACT | {"version": 1})
    save(panel, "hero", {"secondary_button": {"action": "book", "label": "Reservar"}})
    # Ligado, mas sem quadra com horário e preço.
    (button,) = shown(preview(panel), "hero")["buttons"]
    assert button["label"] == "Chamar no WhatsApp"
    assert preview(panel)["page"]["booking_url"] is None


def test_booking_button_follows_the_module(world: World) -> None:
    panel = create_venue(world).panel

    def hrefs() -> list[str]:
        return [b["href"] for b in shown(preview(panel), "hero")["buttons"]]

    panel.ok("PUT", "/modules/online_booking", {"enabled": True})
    assert hrefs() == ["/reservar"] == [preview(panel)["page"]["booking_url"]]
    panel.ok("PUT", "/modules/online_booking", {"enabled": False})
    assert hrefs() == []


def test_automatic_texts(world: World) -> None:
    panel = world.panel()
    for name in ("Beach Tennis", "Padel", "Vôlei", "Futevôlei"):
        panel.ok("POST", "/modalities", {"name": name})
    panel.ok("PUT", "/settings", CONTACT | {"version": 1, "description": "palavra " * 60})
    found = preview(panel)
    listed = "Beach Tennis, Padel, Vôlei e mais em Campinas"
    assert shown(found, "hero")["subtitle"] == listed
    seo = found["page"]["seo"]
    assert seo["title"] == f"Arena Sol: {listed}"
    assert len(seo["description"]) <= 170 and seo["description"].endswith("palavra…")
    # A descrição da arena também abre a seção "Sobre".
    assert shown(found, "about")["body"].startswith("palavra")
    panel.ok("PUT", "/landing/seo", {"version": 2, "seo_title": "Jogue em Campinas"})
    assert preview(panel)["page"]["seo"]["title"] == "Jogue em Campinas"
