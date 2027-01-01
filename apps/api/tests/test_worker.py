import json
from typing import Any
from uuid import UUID

import pytest

from quadraai.modules.notifications import email
from quadraai.worker import runner

from .world import World


@pytest.fixture(autouse=True)
def _empty_outbox(world: World) -> None:
    world.execute("DELETE FROM outbox_events")


def publish(world: World, payload: dict[str, Any] | None = None, attempts: int = 0) -> None:
    world.execute(
        "INSERT INTO outbox_events (tenant_id, type, payload, attempts)"
        " VALUES (:t, 'test', CAST(:p AS jsonb), :a)",
        t=world.alpha.id,
        p=json.dumps(payload or {"a": 1}),
        a=attempts,
    )


def fail(_: UUID | None, __: dict[str, Any]) -> None:
    raise ConnectionError("provedor fora do ar")


def test_success_clears_the_payload(world: World) -> None:
    publish(world, {"to": "alguem@example.com"})
    assert runner.process_batch({"test": lambda *_: None}) == 1
    assert world.scalar("SELECT payload::text FROM outbox_events") == "{}"
    assert runner.process_batch({"test": fail}) == 0


def test_failure_waits_before_retrying(world: World) -> None:
    publish(world)
    runner.process_batch({"test": fail})
    assert world.scalar("SELECT status FROM outbox_events") == "pending"
    assert world.scalar("SELECT available_at > now() + interval '20 seconds' FROM outbox_events")
    assert runner.process_batch({"test": lambda *_: None}) == 0


def test_event_dies_after_the_last_attempt(world: World) -> None:
    publish(world, attempts=runner.MAX_ATTEMPTS - 1)
    runner.process_batch({"test": fail})
    assert world.scalar("SELECT status FROM outbox_events") == "dead"


def test_claimed_event_is_not_processed_twice(world: World) -> None:
    publish(world)
    assert len(runner.claim()) == 1
    assert runner.claim() == []
    # Se o processo cair, outro assume depois do prazo.
    world.execute("UPDATE outbox_events SET locked_until = now() - interval '1 second'")
    assert len(runner.claim()) == 1


def test_batch_follows_the_order_of_the_events(world: World) -> None:
    for number in range(runner.BATCH):
        publish(world, {"n": number})
    # Uma linha alterada muda de lugar na tabela, e sem ordenar sairia no fim.
    world.execute("UPDATE outbox_events SET attempts = 1 WHERE (payload->>'n')::int < 5")
    seen: list[int] = []
    runner.process_batch({"test": lambda _, payload: seen.append(payload["n"])})
    assert seen == list(range(runner.BATCH))


def test_email_escapes_what_people_typed() -> None:
    evil = "Equipe <b>X</b>"
    message = email.Message(
        subject="x", title=evil, body=(evil,), facts=(("Quadra", evil),), quote=evil, note=evil,
        action=("Abrir", "http://x/?a=1&b=2"),
    )  # fmt: skip
    plain, html = email._layout(message, email.Brand(name=evil))
    assert "<b>X</b>" not in html and html.count("&lt;b&gt;") == 7
    assert "http://x/?a=1&b=2" in plain


def test_line_break_cannot_add_a_header() -> None:
    assert email.one_line("Arena\r\nBcc: x@example.com") == "Arena Bcc: x@example.com"
