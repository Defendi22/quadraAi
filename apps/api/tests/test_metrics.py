"""Métricas: o que contam, o que nunca mostram e por onde não saem (PLAN.md, seção 17.4)."""

import json
import logging
import multiprocessing
import re
import socket
import sys
import urllib.request
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid7

import pytest
from fastapi.testclient import TestClient
from prometheus_client import generate_latest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, ProgrammingError

from quadraai import main
from quadraai.core import db_metrics, metrics
from quadraai.core.config import Settings, get_settings
from quadraai.core.db import after_commit, get_engine, transaction
from quadraai.core.logging import JsonFormatter
from quadraai.modules.domains import checks, lookup
from quadraai.modules.notifications import email
from quadraai.modules.reservations import routines
from quadraai.worker import monitoring

from . import metrics_process
from .conftest import ROOT
from .test_reservations import Venue, create_venue
from .world import World


@pytest.fixture(scope="session", autouse=True)
def _worker_metrics() -> None:
    monitoring.start()


@pytest.fixture
def venue(world: World) -> Venue:
    return create_venue(world)


def value(name: str, **labels: str) -> float:
    return metrics.REGISTRY.get_sample_value(f"quadraai_{name}", labels) or 0


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def scrape(port: int) -> str:
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/metrics", timeout=10) as response:
        body: str = response.read().decode()
        return body


# O que contam ---------------------------------------------------------------------------


def requests(route: str, method: str = "GET", status: int = 200) -> float:
    return value(
        "http_request_duration_seconds_count", route=route, method=method, status=str(status)
    )


def test_requests_are_counted_by_route_template(world: World) -> None:
    route = "/api/v1/tenants/{tenant_id}/courts"
    before = requests(route)
    world.panel(world.alpha).get("/courts")
    assert requests(route) == before + 1


def test_invented_paths_and_methods_do_not_create_series(world: World) -> None:
    before = requests("unmatched", status=404), requests("unmatched", "other", 404)
    world.client.get(f"/api/{uuid7()}")
    world.client.request("INVENTADO", f"/api/{uuid7()}")
    assert requests("unmatched", status=404) == before[0] + 1
    assert requests("unmatched", "other", 404) == before[1] + 1
    assert "INVENTADO" not in generate_latest(metrics.REGISTRY).decode()


def test_unexpected_errors_are_counted(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """A resposta 500 nasce fora do middleware, e sem ela não há alerta de erros."""

    def broken(*_: Any, **__: Any) -> None:
        raise RuntimeError("quebrou")

    monkeypatch.setattr(main, "transaction", broken)
    before = requests("/api/health/ready", status=500)
    browser = TestClient(world.client.app, raise_server_exceptions=False)
    assert browser.get("/api/health/ready").status_code == 500
    assert requests("/api/health/ready", status=500) == before + 1


def test_reservations_and_conflicts(venue: Venue) -> None:
    created = value("reservations_created_total", source="staff")
    conflicts = value("conflicts_total", code="slot_unavailable")
    venue.book("10:00")
    assert venue.refuse("10:00")[:2] == (409, "slot_unavailable")
    assert value("reservations_created_total", source="staff") == created + 1
    assert value("conflicts_total", code="slot_unavailable") == conflicts + 1


def test_expired_requests(venue: Venue) -> None:
    venue.rules(requires_approval=True)
    venue.overdue(venue.ask())
    before = value("reservations_expired_total")
    while routines.settle_due():
        pass
    assert value("reservations_expired_total") >= before + 1


def test_what_was_undone_is_not_counted(world: World) -> None:
    counted: list[int] = []
    with pytest.raises(RuntimeError), transaction("api") as db:
        after_commit(db, lambda: counted.append(1))
        raise RuntimeError
    with transaction("api") as db:
        after_commit(db, lambda: counted.append(2))
        assert counted == []
    assert counted == [2]


def test_failed_emails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "smtp_host", "127.0.0.1")
    monkeypatch.setattr(get_settings(), "smtp_port", free_port())
    before = value("emails_total", result="failed")
    with pytest.raises(email.SendError):
        email.send_password_reset("alguem@example.com", "token")
    assert value("emails_total", result="failed") == before + 1


def test_database_connections_and_slow_statements(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(db_metrics, "SLOW_SECONDS", 0.02)
    slow = value("db_slow_statements_total", role="api")
    assert value("db_connections_in_use", role="api") == 0
    with transaction("api") as db:
        db.execute(text("SELECT pg_sleep(0.05)"))
        assert value("db_connections_in_use", role="api") == 1
    with pytest.raises(DBAPIError), transaction("api") as db:
        db.execute(text("SELECT pg_sleep(0.05), 1 / (SELECT 0)"))
    assert value("db_connections_in_use", role="api") == 0
    assert value("db_slow_statements_total", role="api") >= slow + 2
    assert value("db_connections_limit", role="api") == get_settings().db_pool_size + 5


# Totais do banco ------------------------------------------------------------------------


def publish(world: World, status: str, available: str, error: str | None = None) -> None:
    world.execute(
        "INSERT INTO outbox_events (tenant_id, type, payload, status, available_at, last_error)"
        " VALUES (:t, 'test', '{}', :s, now() + CAST(:a AS interval), :e)",
        t=world.alpha.id, s=status, a=available, e=error,
    )  # fmt: skip


def test_outbox_totals(world: World) -> None:
    world.execute("DELETE FROM outbox_events")
    assert value("outbox_delay_seconds") == 0
    publish(world, "pending", "-10 minutes")
    publish(world, "pending", "-1 minute")
    # Espera a próxima tentativa: falhou, mas não está atrasada.
    publish(world, "pending", "1 hour", "SendError")
    publish(world, "dead", "-2 days", "SendError")
    publish(world, "done", "-3 days")
    assert (value("outbox_pending"), value("outbox_retrying"), value("outbox_dead")) == (3, 1, 1)
    assert 600 <= value("outbox_delay_seconds") < 660
    world.execute("DELETE FROM outbox_events")


def test_custom_certificates(world: World) -> None:
    world.execute("DELETE FROM tenant_domains WHERE kind = 'custom'")
    arena = world.create_arena("Arena Certificados")

    def domain(name: str, starts: int | None, ends: int | None, status: str = "active") -> None:
        world.execute(
            "INSERT INTO tenant_domains (tenant_id, hostname, kind, status,"
            " certificate_starts_at, certificate_expires_at) VALUES (:t, :h, 'custom', :s,"
            " now() + make_interval(days => :a), now() + make_interval(days => :b))",
            t=arena.id, h=f"{name}.example.com", s=status, a=starts, b=ends,
        )  # fmt: skip

    domain("novo", -4, 60)
    assert value("certificates_at_risk", scope="custom") == 0
    domain("antigo", None, 30)
    domain("curto", -30, 15)
    assert value("certificates_at_risk", scope="custom") == 0
    domain("vencendo", -55, 9)
    domain("sem-certificado", None, None)
    # A arena levou o domínio embora: não há o que renovar.
    domain("saiu", -60, 1, "degraded")
    assert value("certificates_at_risk", scope="custom") == 2
    left = value("certificate_expiry_timestamp_seconds", scope="custom")
    assert abs(left - (datetime.now(UTC) + timedelta(days=9)).timestamp()) < 60
    world.execute("UPDATE tenants SET status = 'cancelled' WHERE id = :t", t=arena.id)
    assert value("certificates_at_risk", scope="custom") == 0


@pytest.mark.parametrize("function", ["outbox_totals", "certificate_totals"])
def test_only_the_worker_reads_the_totals(world: World, function: str) -> None:
    with transaction("worker") as db:
        db.execute(text(f"SELECT * FROM {function}()"))
    for role in ("api", "platform"):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            get_engine(
                role  # type: ignore[arg-type]
            ).begin() as connection,
        ):
            connection.execute(text(f"SELECT * FROM {function}()"))


def test_totals_do_not_hide_the_other_metrics(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sem banco, o andamento do worker continua aparecendo."""

    def down(*_: Any, **__: Any) -> None:
        raise ConnectionError

    monkeypatch.setattr(monitoring, "transaction", down)
    body = generate_latest(metrics.REGISTRY).decode()
    assert "quadraai_worker_last_pass_timestamp_seconds" in body
    assert "quadraai_outbox_pending" not in body


def test_platform_certificate(monkeypatch: pytest.MonkeyPatch) -> None:
    assert checks.check_platform_certificate() is None
    monkeypatch.setattr(get_settings(), "dashboard_url", "https://app.example.com")
    now = datetime.now(UTC)
    for left, at_risk in ((60, 0), (10, 1), (None, 1)):
        served = lookup.Certificate(now - timedelta(days=30), now + timedelta(days=left or 0))
        monkeypatch.setattr(
            lookup, "served_certificate", lambda _, found=served if left else None: found
        )
        monitoring.record_platform(checks.check_platform_certificate())
        assert value("certificates_at_risk", scope="platform") == at_risk


def test_allocations_and_heartbeat() -> None:
    monitoring.record_allocations(3)
    monitoring.beat("tasks")
    now = datetime.now(UTC).timestamp()
    assert value("allocation_mismatches") == 3
    assert now - value("allocation_check_timestamp_seconds") < 5
    assert now - value("worker_last_pass_timestamp_seconds", loop="tasks") < 5


# O que nunca mostram --------------------------------------------------------------------


def test_nothing_identifies_an_arena_or_a_person(venue: Venue) -> None:
    venue.book()
    world = venue.panel.world
    body = generate_latest(metrics.REGISTRY).decode()
    for arena in (venue.panel.arena, *world.arenas.values()):
        assert str(arena.id) not in body and arena.slug not in body
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-|@|example|Lia", body)
    labels = set(re.findall(r'[{,]([a-z_]+)="', body))
    assert labels <= {"route", "method", "status", "le", "code", "source", "result", "role",
                      "loop", "scope"}  # fmt: skip


def test_logged_errors_leave_out_what_people_typed(world: World) -> None:
    def logged(error: BaseException) -> str:
        record = logging.LogRecord("quadraai", logging.ERROR, "", 0, "erro", None,
                                   (type(error), error, error.__traceback__))  # fmt: skip
        found: str = json.loads(JsonFormatter().format(record))["exception"]
        return found

    person = "ana.souza@example.com"
    with pytest.raises(DBAPIError) as duplicated, transaction("platform") as db:
        db.execute(text("SELECT CAST(:v AS integer)"), {"v": person})
    assert person in str(duplicated.value.orig)
    found = logged(duplicated.value)
    assert person not in found and "22P02" in found and "test_metrics.py" in found

    try:
        try:
            raise ValueError(person)
        except ValueError as cause:
            raise ExceptionGroup(person, [KeyError(person)]) from cause
    except ExceptionGroup as group:
        found = logged(group)
    assert person not in found
    assert all(name in found for name in ("ValueError", "ExceptionGroup", "KeyError"))
    assert "recipient_refused [450]" in logged(email.SendError("recipient_refused [450]"))


# Por onde não saem ----------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/metrics", "/api/metrics", "/api/internal/metrics"])
def test_the_public_port_has_no_metrics(world: World, path: str) -> None:
    response = world.client.get(path)
    assert response.status_code == 404 and "quadraai_" not in response.text


def test_nothing_forwards_or_publishes_the_metrics_port() -> None:
    """O Nginx só repassa para endereços fixos, e a porta das métricas não é um deles."""
    port = str(Settings.model_fields["metrics_port"].default)
    nginx = [file for file in (ROOT / "infrastructure/nginx").rglob("*") if file.is_file()]
    assert nginx
    text_of = {file: file.read_text("utf-8") for file in nginx}
    for file, content in text_of.items():
        assert port not in content, file
    # O que o contêiner troca ao iniciar não vem da requisição.
    config = "\n".join(re.sub(r"(?m)^\s*#.*$", "", content) for content in text_of.values())
    servers = re.findall(r"^\s*server\s+(api|worker)(?::(\d+))?\b", config, re.M)
    assert servers and set(servers) == {("api", "8000")}
    # Uma variável no destino deixaria a requisição escolher a porta.
    for target in re.findall(r"proxy_pass\s+([^;]+);", config):
        fixed = re.sub(r"\$\{[A-Z_]+\}", "", target)
        assert not re.search(r"\$|(api|worker):\d", fixed), target
    for file in [ROOT / "docker-compose.yml", *(ROOT / "infrastructure").rglob("*.yml")]:
        for line in file.read_text("utf-8").splitlines():
            if "ports" in line or re.match(r'\s*-\s*"?[\d.:${}A-Z_-]+:\d+"?\s*$', line):
                assert port not in line, file


def test_every_alert_reads_a_metric_that_exists(world: World) -> None:
    """Um nome trocado deixaria o alerta calado para sempre."""
    rules = (ROOT / "infrastructure/monitoring/prometheus/rules/alerts.yml").read_text("utf-8")
    body = generate_latest(metrics.REGISTRY).decode()
    exposed = set(re.findall(r"^# TYPE (quadraai_\w+)", body, re.M))
    # Gravadas pelo backup, e não por este código.
    from_backup = {
        "quadraai_backup_last_success_timestamp_seconds",
        "quadraai_wal_last_archived_timestamp_seconds",
        "quadraai_anonymizations_last_export_timestamp_seconds",
        "quadraai_media_copy_last_success_timestamp_seconds",
    }
    used = set(re.findall(r"\b(quadraai_\w+?)(?:_count|_bucket|_sum)?\b(?=[\s{)\[])", rules))
    assert len(used) > 5
    assert used - from_backup <= exposed

    guide = (ROOT / "docs/runbooks/monitoramento.md").read_text("utf-8")
    titles = set(re.findall(r"^### (.+)$", guide, re.M))
    # O sinal de vida não chega a ninguém por e-mail.
    assert set(re.findall(r"^ +titulo: (.+)$", rules, re.M)) <= titles


# Vários processos -----------------------------------------------------------------------


@pytest.fixture
def two_processes() -> Iterator[int]:
    spawn = multiprocessing.get_context("spawn")
    port, stop = free_port(), spawn.Event()
    ready = [spawn.Event() for _ in range(2)]
    running = [
        spawn.Process(target=metrics_process.run, args=(port, amount, event, stop), daemon=True)
        for amount, event in zip((2, 5), ready, strict=True)
    ]
    for process in running:
        process.start()
    assert all(event.wait(30) for event in ready)
    yield port
    stop.set()
    for process in running:
        process.join(10)


def test_any_process_answers_for_all(two_processes: int) -> None:
    for _ in range(6):
        body = scrape(two_processes)
        assert re.search(r'duration_seconds_count\{.*"/api/teste".*\} 7\.0', body)
        assert 'quadraai_db_connections_in_use{role="api"} 7.0' in body


def test_a_busy_port_does_not_stop_the_api() -> None:
    """Em Windows, duas escutas na mesma porta são aceitas."""
    if sys.platform == "win32":
        pytest.skip("só no Linux")
    with socket.socket() as taken:
        taken.bind(("", 0))
        taken.listen()
        metrics.serve(taken.getsockname()[1])()


def test_one_process_serves_alone() -> None:
    port = free_port()
    close = metrics.serve(port)
    try:
        assert "quadraai_http_request_duration_seconds" in scrape(port)
    finally:
        close()
    metrics.serve(0)()
