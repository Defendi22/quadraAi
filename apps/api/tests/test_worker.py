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


def test_email_escapes_the_arena_name() -> None:
    plain, html = email._layout("Equipe <b>X</b>", "corpo", "Abrir", "http://x/?a=1&b=2", "nota")
    assert "<b>X</b>" not in html and "&lt;b&gt;" in html
    assert "http://x/?a=1&b=2" in plain
