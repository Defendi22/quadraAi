"""Modalidades, estrutura, serviços, quadras e imagens."""

import io
import urllib.error
import urllib.request
from typing import Any
from uuid import uuid7

import pytest
from PIL import Image

from quadraai.core import storage
from quadraai.modules.catalog import media
from quadraai.worker import runner

from .world import Panel, World


def test_modality_from_the_catalog_or_from_scratch(world: World) -> None:
    panel = world.panel()
    catalog = {item["key"]: item for item in panel.get("/modalities/catalog")}
    assert len(catalog) == 15
    chosen = catalog["futevolei"]["id"]
    first = panel.ok("POST", "/modalities", {"catalog_id": chosen})
    assert (first["name"], first["icon"], first["position"]) == ("Futevôlei", "futevolei", 0)
    own = panel.ok("POST", "/modalities", {"name": "Tamboréu", "description": "Da casa"})
    assert (own["catalog_id"], own["position"]) == (None, 1)
    # Nem maiúsculas criam um nome repetido.
    status, code, fields = panel.error("POST", "/modalities", {"name": "futevôlei"})
    assert (status, code, list(fields)) == (409, "name_taken", ["name"])
    assert panel.error("POST", "/modalities", {"catalog_id": str(uuid7())})[0] == 422
    assert panel.error("POST", "/modalities", {})[0] == 422


def test_partial_update_and_versions(world: World) -> None:
    panel = world.panel()
    row = panel.ok("POST", "/modalities", {"name": "Padel", "description": "Vidro"})
    url = f"/modalities/{row['id']}"
    assert panel.ok("PATCH", url, {"version": 1, "description": None})["description"] is None
    # Salvar sem mudar nada não gera versão nem registro.
    before = world.config_version(panel.arena)
    assert panel.ok("PATCH", url, {"version": 2, "name": "Padel"})["version"] == 2
    assert world.config_version(panel.arena) == before
    assert panel.error("PATCH", url, {"version": 2, "name": None})[0] == 422
    assert panel.error("PATCH", url, {"version": 1, "name": "Outro"})[1] == "version_conflict"


def test_order_needs_the_complete_list(world: World) -> None:
    panel = world.panel()
    ids = [panel.ok("POST", "/facilities", {"name": name})["id"] for name in ("Bar", "Loja", "Spa")]
    reordered = panel.ok("PUT", "/facilities/order", {"ids": ids[::-1]})
    assert [item["name"] for item in reordered] == ["Spa", "Loja", "Bar"]
    assert [item["position"] for item in reordered] == [0, 1, 2]
    for wrong in (ids[:2], [*ids, str(uuid7())], [ids[0], ids[0], ids[1]]):
        assert panel.error("PUT", "/facilities/order", {"ids": wrong})[1] == "version_conflict"
    panel.ok("DELETE", f"/facilities/{ids[0]}")
    assert [item["name"] for item in panel.get("/facilities")] == ["Spa", "Loja"]


def test_modality_impact(world: World) -> None:
    panel = world.panel()
    first, second = (
        panel.ok("POST", "/modalities", {"name": name})["id"] for name in ("Futsal", "Vôlei")
    )
    panel.ok("POST", "/courts", {"name": "Só futsal", "modality_ids": [first]})
    panel.ok("POST", "/courts", {"name": "Mista", "modality_ids": [first, second]})
    impact = panel.get(f"/modalities/{first}/impact")
    assert impact == {
        "courts": 2, "courts_without_other": 1, "pricing_rules": 0, "upcoming_reservations": 0,
    }  # fmt: skip


def test_service_price_and_archive(world: World) -> None:
    panel = world.panel()
    photo = world.media(panel.arena)
    base = {"name": "Aula", "kind": "class", "media_ids": [photo]}
    assert panel.error("POST", "/services", base | {"price_mode": "fixed"})[0] == 422
    free = base | {"price_mode": "free", "price_cents": 1}
    assert panel.error("POST", "/services", free)[0] == 422
    row = panel.ok("POST", "/services", base | {"price_mode": "from", "price_cents": 8000})
    url = f"/services/{row['id']}"
    # Trocar só o tipo de preço deixaria um valor sem sentido.
    assert panel.error("PATCH", url, {"version": 1, "price_mode": "free"})[0] == 422
    change = {"version": 1, "price_mode": "on_request", "price_cents": None}
    assert panel.ok("PATCH", url, change)["media_ids"] == [photo]
    assert panel.error("DELETE", f"/media/{photo}")[1] == "media_in_use"
    panel.ok("POST", f"{url}/archive")
    assert panel.get("/services") == []
    panel.ok("DELETE", f"/media/{photo}")


def test_court_life(world: World) -> None:
    panel = world.panel()
    modality = panel.ok("POST", "/modalities", {"name": "Beach Tennis"})["id"]
    photos = [world.media(panel.arena) for _ in range(2)]
    court = panel.ok(
        "POST", "/courts",
        {"name": "Central", "capacity": 8, "base_price_cents": 12000, "features": ["LED"],
         "modality_ids": [modality], "media_ids": photos},
    )  # fmt: skip
    url = f"/courts/{court['id']}"
    assert panel.get(url) == court
    changed = panel.ok("PATCH", url, {"version": 1, "media_ids": photos[::-1], "modality_ids": []})
    assert (changed["media_ids"], changed["modality_ids"]) == (photos[::-1], [])
    entry = panel.get("/audit-logs?limit=1")["items"][0]["changes"]
    assert entry == {"modality_ids": [[modality], []], "media_ids": [photos, photos[::-1]]}
    twice = {"version": 2, "media_ids": [photos[0], photos[0]]}
    assert panel.error("PATCH", url, twice)[0] == 422
    assert panel.error("POST", "/courts", {"name": "CENTRAL"})[1] == "name_taken"

    panel.ok("PUT", f"/operating-hours{url}", {"version": 0, "ranges": []})
    panel.ok("PUT", f"/booking-rules{url}", {"version": 0, "buffer_minutes": 5})
    closed = {"date": "2030-01-01", "court_id": court["id"], "is_closed": True}
    panel.ok("POST", "/special-dates", closed)
    panel.ok("POST", f"{url}/archive")
    # Some de todas as telas e libera o nome.
    assert panel.error("GET", url)[0] == 404
    assert panel.get("/operating-hours")["courts"] == []
    assert panel.get("/booking-rules")["courts"] == []
    assert panel.get("/special-dates?year=2030") == []
    panel.ok("POST", "/courts", {"name": "Central"})


def test_reception_reads_courts_but_does_not_change_them(world: World) -> None:
    owner = world.panel()
    owner.ok("POST", "/courts", {"name": "Quadra 1"})
    reception = world.panel(owner.arena, "reception")
    assert len(reception.get("/courts")) == 1
    assert reception.error("POST", "/courts", {"name": "Quadra 2"})[1] == "permission_denied"


def test_global_catalog_is_managed_by_the_console(world: World) -> None:
    url, headers = "/api/platform/catalogs/facilities", world.admin_headers
    key = f"item-{uuid7().hex[-12:]}"
    body = {"key": key, "name": "Sauna", "icon": "sauna"}
    created = world.client.post(url, headers=headers, json=body)
    assert created.status_code == 201
    assert world.client.post(url, headers=headers, json=body).status_code == 409
    panel = world.panel(world.alpha)
    assert key in {item["key"] for item in panel.get("/facilities/catalog")}
    hide = world.client.patch(
        f"{url}/{created.json()['id']}", headers=headers, json={"is_active": False}
    )
    assert hide.status_code == 200
    assert key not in {item["key"] for item in panel.get("/facilities/catalog")}
    owner = world.headers(panel.email)
    assert world.client.get(url, headers=owner).status_code == 404


# Imagens: envio real ao armazenamento -----------------------------------------------------


def photo_bytes(size: tuple[int, int] = (800, 600)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, (20, 120, 60)).save(buffer, "JPEG")
    return buffer.getvalue()


def put(url: str, content: bytes, mime_type: str = "image/jpeg") -> int:
    request = urllib.request.Request(url, content, {"Content-Type": mime_type}, method="PUT")
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return int(response.status)
    except urllib.error.HTTPError as error:
        return error.code


def start(panel: Panel, content: bytes, **changes: Any) -> Any:
    body = {"kind": "photo", "mime_type": "image/jpeg", "alt_text": "Quadra vazia"}
    return panel.ok("POST", "/media/uploads", body | {"size_bytes": len(content)} | changes)


@pytest.fixture
def uploader(world: World) -> Panel:
    """Arena nova com a fila vazia: o convite de criação já saiu do caminho."""
    panel = world.panel()
    world.execute("DELETE FROM outbox_events")
    return panel


def test_upload_from_the_browser_to_the_public_file(uploader: Panel) -> None:
    panel, content = uploader, photo_bytes()
    upload = start(panel, content)
    media_id = upload["media"]["id"]
    assert put(upload["upload_url"], content) == 200
    # O arquivo enviado não é público, nem antes nem depois de processado.
    original = upload["upload_url"].split("?")[0]
    with pytest.raises(urllib.error.HTTPError):
        urllib.request.urlopen(original, timeout=10)

    url = f"/media/{media_id}"
    assert panel.ok("POST", f"{url}/complete")["status"] == "processing"
    assert panel.ok("POST", f"{url}/complete")["status"] == "processing"
    assert runner.process_batch() == 1  # A repetição não gerou outro trabalho.
    ready = panel.get(url)
    assert (ready["status"], ready["width"], ready["height"]) == ("ready", 800, 600)
    assert [v["width"] for v in ready["variants"]] == [480, 800]
    with urllib.request.urlopen(ready["variants"][0]["url"], timeout=10) as response:
        assert response.headers["Content-Type"] == "image/webp"
        assert "immutable" in response.headers["Cache-Control"]
        assert Image.open(io.BytesIO(response.read())).size == (480, 360)
    key = f"tenants/{panel.arena.id}/{media_id}"
    assert storage.read_upload(key, max_bytes=10**7) is None

    # Processar de novo, como após uma queda do worker, não muda nada.
    media.process_upload(panel.arena.id, ready["id"])
    assert panel.get(url) == ready
    panel.ok("DELETE", url)
    assert runner.process_batch() == 1
    with pytest.raises(urllib.error.HTTPError):
        urllib.request.urlopen(ready["variants"][0]["url"], timeout=10)


def test_signature_fixes_the_type_and_the_size(world: World) -> None:
    content = photo_bytes()
    url = start(world.panel(world.alpha), content)["upload_url"]
    assert put(url, content + b"x") == 403
    assert put(url, content, "text/html") == 403


def test_disguised_file_is_rejected_with_a_reason(uploader: Panel) -> None:
    panel, content = uploader, b"<html><script>alert(1)</script></html>"
    upload = start(panel, content)
    assert put(upload["upload_url"], content) == 200
    url = f"/media/{upload['media']['id']}"
    panel.ok("POST", f"{url}/complete")
    runner.process_batch()
    found = panel.get(url)
    assert (found["status"], found["variants"]) == ("rejected", [])
    assert "não é uma imagem" in found["rejection_reason"]
    body = {"name": "Vôlei", "media_id": found["id"]}
    assert list(panel.error("POST", "/modalities", body)[2]) == ["media_id"]


def test_abandoned_upload_is_removed_later(world: World, uploader: Panel) -> None:
    panel = uploader
    row = start(panel, photo_bytes())["media"]
    assert runner.process_batch() == 0
    world.execute("UPDATE outbox_events SET available_at = now() WHERE type = 'media.expire'")
    assert runner.process_batch() == 1
    assert panel.error("GET", f"/media/{row['id']}")[0] == 404


@pytest.mark.parametrize(
    "change",
    [
        {"mime_type": "image/svg+xml"},
        {"size_bytes": 10 * 1024 * 1024 + 1},
        {"alt_text": ""},
        {"kind": "video"},
    ],
)
def test_upload_limits(world: World, change: dict[str, Any]) -> None:
    body = {"kind": "photo", "mime_type": "image/png", "size_bytes": 10, "alt_text": "Quadra"}
    panel = world.panel(world.alpha)
    assert panel.error("POST", "/media/uploads", body | change)[0] == 422


def test_media_pages(world: World) -> None:
    panel = world.panel()
    ids = [world.media(panel.arena) for _ in range(3)]
    page = panel.get("/media?limit=2")
    assert [item["id"] for item in page["items"]] == ids[:0:-1]
    rest = panel.get(f"/media?limit=2&cursor={page['next_cursor']}")
    assert ([item["id"] for item in rest["items"]], rest["next_cursor"]) == (ids[:1], None)
    renamed = panel.ok("PATCH", f"/media/{ids[0]}", {"alt_text": "Vista aérea"})
    assert renamed["alt_text"] == "Vista aérea"
