"""O que qualquer visitante recebe em GET /api/public/site, e a publicação da página."""

from typing import Any

import pytest

from .test_landing_and_payments import save, section
from .test_page import CONTACT, NIGHT, preview, ready_photo
from .world import Arena, Panel, World


def visit(world: World, arena: Arena, etag: str | None = None) -> Any:
    headers = {"X-Tenant-Host": f"{arena.slug}.localhost"}
    if etag:
        headers["If-None-Match"] = etag
    return world.client.get("/api/public/site", headers=headers)


def published(world: World) -> Panel:
    panel = world.panel()
    panel.ok("PUT", "/settings", CONTACT | {"version": 1})
    panel.ok("POST", "/landing/publish")
    return panel


def test_page_is_only_public_while_published(world: World) -> None:
    panel = world.panel()
    save(panel, "faq", {"items": [{"question": "Tem vestiário?", "answer": "Sim."}]})
    body = visit(world, panel.arena).json()
    # Antes de publicar, sai o nome e nada do que a arena escreveu.
    assert (body["name"], body["is_published"], body["page"]) == ("Arena Teste", False, None)
    assert "vestiário" not in str(body)

    panel.ok("PUT", "/settings", CONTACT | {"version": 1})
    moment = panel.ok("POST", "/landing/publish")["published_at"]
    assert moment and panel.get("/context")["published_at"] == moment
    body = visit(world, panel.arena).json()
    assert body["is_published"] and "vestiário" in str(body)
    # A página no ar é a mesma que a prévia mostrava.
    assert body["page"] == preview(panel)["page"]

    assert panel.ok("POST", "/landing/unpublish") == {"published_at": None}
    assert visit(world, panel.arena).json()["page"] is None


def test_publishing_needs_a_way_to_reach_the_arena(world: World) -> None:
    panel = world.panel()
    assert panel.error("POST", "/landing/publish")[:2] == (422, "page_not_ready")
    assert panel.get("/context")["published_at"] is None


def test_publishing_is_audited_once(world: World) -> None:
    panel = published(world)
    version = world.config_version(panel.arena)
    first = panel.get("/context")["published_at"]
    assert panel.ok("POST", "/landing/publish")["published_at"] == first
    assert world.config_version(panel.arena) == version
    panel.ok("POST", "/landing/unpublish")
    actions = [item["action"] for item in panel.get("/audit-logs")["items"]]
    assert actions[:2] == ["page.unpublished", "page.published"]
    assert actions.count("page.published") == 1


@pytest.mark.parametrize("action", ["publish", "unpublish"])
def test_reception_cannot_publish(world: World, action: str) -> None:
    panel = world.panel(world.alpha, "reception")
    assert panel.error("POST", f"/landing/{action}")[0] == 403


def test_checklist_ends_with_publishing(world: World) -> None:
    panel = world.panel()
    assert panel.get("/setup")[-1] == {"key": "publish", "done": False}
    panel.ok("PUT", "/settings", CONTACT | {"version": 1})
    panel.ok("POST", "/landing/publish")
    assert panel.get("/setup")[-1] == {"key": "publish", "done": True}


def test_disabled_section_never_reaches_the_visitor(world: World) -> None:
    panel = published(world)
    panel.ok("PUT", "/landing/seo", {"version": 2, "seo_title": "Quadras", "seo_description": "Oi"})
    assert visit(world, panel.arena).json()["page"]["business"]["street"] == "Rua das Quadras, 100"
    for kind in ("location", "contact"):
        row = section(panel, kind)
        body = {"version": row["version"], "enabled": False}
        panel.ok("PATCH", f"/landing/sections/{row['id']}", body)
    page = visit(world, panel.arena).json()["page"]
    assert {s["type"] for s in page["sections"]}.isdisjoint({"location", "contact"})
    # Nem pelos dados estruturados.
    assert not any(page["business"].values())
    assert "Rua das Quadras" not in str(page)


def test_every_saved_change_reaches_the_next_visit(world: World) -> None:
    panel = published(world)
    etag = visit(world, panel.arena).headers["etag"]
    same = visit(world, panel.arena, etag)
    assert (same.status_code, same.content, same.headers["etag"]) == (304, b"", etag)
    # O Nginx enfraquece o ETag ao comprimir, e o navegador pode mandar vários.
    assert visit(world, panel.arena, f'"velho", W/{etag}').status_code == 304

    changes: list[tuple[str, str, Any]] = [
        ("POST", "/courts", {"name": "Quadra 1", "base_price_cents": 9000}),
        ("POST", "/pricing-rules", NIGHT),
        ("POST", "/services", {"name": "Aula", "kind": "class", "price_mode": "on_request"}),
        ("PUT", "/landing/seo", {"version": 2, "seo_title": "Novo título"}),
        ("POST", "/landing/unpublish", None),
    ]
    for method, path, body in changes:
        panel.ok(method, path, body)
        fresh = visit(world, panel.arena, etag)
        assert fresh.status_code == 200, path
        etag = fresh.headers["etag"]


def test_version_follows_exceptions_that_expire(world: World) -> None:
    panel = published(world)
    world.execute(
        "INSERT INTO tenant_features"
        " (tenant_id, module_key, effect, reason, created_by, expires_at)"
        " SELECT :t, 'online_booking', 'grant', 'teste', user_id, now() + interval '1 hour'"
        " FROM platform_admins LIMIT 1",
        t=panel.arena.id,
    )
    etag = visit(world, panel.arena).headers["etag"]
    assert visit(world, panel.arena, etag).status_code == 304
    # O prazo venceu sem ninguém salvar nada.
    world.execute(
        "UPDATE tenant_features SET expires_at = now() - interval '1 second' WHERE tenant_id = :t",
        t=panel.arena.id,
    )
    assert visit(world, panel.arena, etag).status_code == 200


def test_two_arenas_never_share_a_version(world: World) -> None:
    one, other = published(world), published(world)
    etag = visit(world, one.arena).headers["etag"]
    answer = visit(world, other.arena, etag)
    assert answer.status_code == 200
    assert answer.json()["slug"] == other.arena.slug


def test_suspended_arena_leaves_the_air_even_for_who_has_a_copy(world: World) -> None:
    panel = published(world)
    etag = visit(world, panel.arena).headers["etag"]
    world.execute("UPDATE tenants SET status = 'suspended' WHERE id = :t", t=panel.arena.id)
    assert visit(world, panel.arena, etag).status_code == 403


def test_secondary_address_only_tells_where_to_go(world: World) -> None:
    panel = published(world)
    panel.ok("PUT", "/modules/custom_domain", {"enabled": True})
    world.execute(
        "UPDATE tenant_domains SET is_primary = false WHERE tenant_id = :t", t=panel.arena.id
    )
    world.execute(
        "INSERT INTO tenant_domains (tenant_id, hostname, kind, status, is_primary)"
        " VALUES (:t, :h, 'custom', 'active', true)",
        t=panel.arena.id,
        h=f"www.{panel.arena.slug}.com.br",
    )
    body = visit(world, panel.arena).json()
    assert (body["is_canonical_host"], body["page"]) == (False, None)
    assert f"www.{panel.arena.slug}.com.br" in body["canonical_url"]


def test_structured_data_keeps_the_photo_and_the_place(world: World) -> None:
    panel = published(world)
    photo = ready_photo(world, panel)
    panel.ok("PUT", "/landing/seo", {"version": 2, "seo_image_id": photo})
    page = visit(world, panel.arena).json()["page"]
    assert page["seo"]["image"]["sources"][0]["url"].endswith("a/480.webp")
    business = page["business"]
    assert (business["city"], business["postal_code"]) == ("Campinas", "13025000")
    assert business["phone"] == "+5519987654321"
    assert business["links"] == ["https://instagram.com/arenasol"]
    assert business["hours"][0]["ranges"] == [{"open_minute": 480, "close_minute": 1320}]
