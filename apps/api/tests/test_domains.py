"""Domínio próprio: cadastro, verificação por DNS, certificado e troca de dono."""

import socket
import ssl
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import dns.flags
import dns.message
import dns.rcode
import dns.rrset
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from quadraai.core.config import get_settings
from quadraai.modules.domains import checks, lookup
from quadraai.modules.domains.hostnames import parse_own
from quadraai.modules.domains.lifecycle import Answer, Step, advance, is_expiring, next_check
from quadraai.worker import runner

from .world import Panel, World

IP = "203.0.113.10"


@dataclass
class Internet:
    """O DNS e a borda, como o worker os vê."""

    txt: dict[str, set[str]] = field(default_factory=dict)
    a: dict[str, set[str]] = field(default_factory=dict)
    aaaa: dict[str, set[str]] = field(default_factory=dict)
    no_caa: set[str] = field(default_factory=set)
    certificates: dict[str, timedelta] = field(default_factory=dict)
    down: bool = False

    def _answer[T](self, found: T) -> T:
        if self.down:
            raise lookup.DnsUnavailable("sem resposta")
        return found

    def texts(self, name: str) -> set[str]:
        return self._answer(self.txt.get(name, set()))

    def addresses(self, name: str) -> tuple[set[str], set[str]]:
        return self._answer((self.a.get(name, set()), self.aaaa.get(name, set())))

    def may_issue(self, hostname: str, root: str) -> bool:
        return self._answer(root not in self.no_caa)

    def served_certificate(self, hostname: str) -> lookup.Certificate | None:
        left = self.certificates.get(hostname)
        now = datetime.now(UTC)
        return lookup.Certificate(now + left - timedelta(days=64), now + left) if left else None


@pytest.fixture
def internet(monkeypatch: pytest.MonkeyPatch) -> Internet:
    fake = Internet()
    for name in ("texts", "addresses", "may_issue", "served_certificate"):
        monkeypatch.setattr(lookup, name, getattr(fake, name))
    return fake


class Domain:
    """Um domínio próprio em uma arena, do cadastro em diante."""

    def __init__(self, world: World, internet: Internet, name: str, panel: Panel | None = None):
        self.world, self.internet, self.name = world, internet, name
        self.panel = panel or world.panel()
        self.panel.ok("PUT", "/modules/custom_domain", {"enabled": True})
        self.panel.ok("POST", "/domains", {"hostname": name})

    @property
    def item(self) -> dict[str, Any]:
        items = self.panel.get("/domains")["items"]
        found: dict[str, Any] = next(x for x in items if x["hostname"] == f"www.{self.name}")
        return found

    @property
    def url(self) -> str:
        return f"/domains/{self.item['id']}"

    def record(self, kind: str) -> dict[str, Any]:
        found: dict[str, Any] = next(x for x in self.item["records"] if x["type"] == kind)
        return found

    def prove(self) -> None:
        proofs = self.internet.txt.setdefault(f"_quadraai-verify.{self.name}", set())
        proofs.add(self.record("TXT")["value"])

    def point(self) -> None:
        self.internet.a[f"www.{self.name}"] = {IP}
        self.internet.a[self.name] = {IP}

    def certify(self, left: timedelta = timedelta(days=60)) -> None:
        self.internet.certificates[f"www.{self.name}"] = left
        self.internet.certificates[self.name] = left

    def check(self) -> str:
        rows = self.world.scalar(
            "SELECT array_agg(id ORDER BY hostname DESC) FROM tenant_domains"
            " WHERE tenant_id = :t AND kind = 'custom'", t=self.panel.arena.id,
        )  # fmt: skip
        for row_id in rows:
            checks.check(self.panel.arena.id, row_id)
        return str(self.item["status"])

    def online(self) -> Domain:
        self.prove()
        self.point()
        self.certify()
        assert self.check() == "active"
        return self

    def age(self, days: int) -> None:
        self.world.execute(
            "UPDATE tenant_domains SET status_since = now() - make_interval(days => :d)"
            " WHERE tenant_id = :t AND kind = 'custom'", d=days, t=self.panel.arena.id,
        )  # fmt: skip

    def visit(self, host: str | None = None) -> Any:
        return self.world.client.get(
            "/api/public/site", headers={"X-Tenant-Host": host or f"www.{self.name}"}
        )

    def history(self) -> list[str]:
        return [item["action"] for item in self.panel.get("/audit-logs")["items"]]


# Cadastro ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "typed,hostname",
    [("arena.com.br", "www.arena.com.br"), ("WWW.Arena.com.br.", "www.arena.com.br"),
     ("https://www.arena.com.br/quadras?a=1", "www.arena.com.br"),
     ("quadras.clube.com.br", "quadras.clube.com.br"),
     ("são-paulo.com.br", "www.xn--so-paulo-rza.com.br")],
)  # fmt: skip
def test_typed_domain_becomes_the_address(typed: str, hostname: str) -> None:
    assert parse_own(typed, "quadraai.com.br") == hostname


@pytest.mark.parametrize(
    "typed",
    ["", "arena", "com.br", "10.0.0.1", "[::1]", "a_b.com.br", "-a.com.br", "*.arena.com.br",
     "arena.com.br@evil.com", "quadraai.com.br", "outra.quadraai.com.br"],
)  # fmt: skip
def test_invalid_or_platform_domains_are_refused(typed: str) -> None:
    with pytest.raises(ValueError):
        parse_own(typed, "quadraai.com.br")


def test_new_domain_explains_the_records_and_does_not_answer(
    world: World, internet: Internet
) -> None:
    domain = Domain(world, internet, "cadastro.com.br")
    item = domain.item
    assert (item["status"], item["root_hostname"]) == ("pending_verification", "cadastro.com.br")
    assert [(r["type"], r["name"], r["optional"], r["state"]) for r in item["records"]] == [
        ("TXT", "_quadraai-verify", False, "waiting"),
        ("CNAME", "www", False, "waiting"),
        ("A", "@", True, "waiting"),
    ]
    assert [r["value"] for r in item["records"][1:]] == ["dominios.localhost", IP]
    assert domain.visit().status_code == 404
    assert "domain.added" in domain.history()

    error = domain.panel.error("POST", "/domains", {"hostname": "www.cadastro.com.br"})
    assert error == (422, "validation_error", {"hostname": "Este domínio já está na lista."})


def test_domains_need_the_module_and_have_a_limit(world: World, internet: Internet) -> None:
    basic = world.panel(plan="inicial")
    body = {"hostname": "limite.com.br"}
    assert basic.error("POST", "/domains", body)[:2] == (403, "module_not_in_plan")
    found = basic.get("/domains")
    assert (found["module_available"], len(found["items"])) == (False, 1)

    panel = world.panel()
    assert panel.error("POST", "/domains", body)[:2] == (403, "module_disabled")
    panel.ok("PUT", "/modules/custom_domain", {"enabled": True})
    for number in range(3):
        panel.ok("POST", "/domains", {"hostname": f"limite{number}.com.br"})
    assert "hostname" in panel.error("POST", "/domains", body)[2]


# Verificação ------------------------------------------------------------------------------


def test_domain_goes_live_step_by_step(world: World, internet: Internet) -> None:
    domain = Domain(world, internet, "passos.com.br")
    assert domain.check() == "pending_verification"
    assert domain.record("TXT")["message"] == "Ainda não encontramos este registro."

    internet.txt["_quadraai-verify.passos.com.br"] = {"quadraai-verify=outro"}
    domain.check()
    assert domain.record("TXT")["state"] == "wrong"

    domain.prove()
    internet.a["www.passos.com.br"] = {"104.21.0.1"}
    assert domain.check() == "verified"
    assert domain.record("TXT")["state"] == "ok"
    assert "104.21.0.1" in domain.record("CNAME")["message"]
    assert world.client.get("/api/internal/certificate-hostnames").text.count("passos") == 0

    domain.point()
    internet.aaaa["www.passos.com.br"] = {"2001:db8::1"}
    assert domain.check() == "verified"
    assert "AAAA" in domain.record("CNAME")["message"]
    internet.aaaa.clear()
    internet.no_caa.add("passos.com.br")
    assert domain.check() == "verified"
    assert "CAA" in domain.record("CNAME")["message"]
    internet.no_caa.clear()

    assert domain.check() == "provisioning"
    assert domain.visit().status_code == 404
    waiting = world.client.get("/api/internal/certificate-hostnames").text.splitlines()
    assert {"www.passos.com.br", "passos.com.br"} <= set(waiting)

    domain.certify()
    assert domain.check() == "active"
    assert all(record["state"] == "ok" for record in domain.item["records"])
    # Entra no ar como mais um endereço: quem escolhe o principal é a arena.
    assert domain.visit().json()["is_canonical_host"] is False
    assert domain.history()[:2] == ["domain.active", "domain.active"]


def test_primary_domain_receives_the_redirects(world: World, internet: Internet) -> None:
    domain = Domain(world, internet, "principal.com.br")
    panel, slug = domain.panel, domain.panel.arena.slug
    assert panel.error("POST", f"{domain.url}/make-primary")[:2] == (409, "domain_not_ready")
    domain.online()
    before = world.config_version(panel.arena)
    panel.ok("POST", f"{domain.url}/make-primary")
    assert world.config_version(panel.arena) == before + 1
    assert domain.visit().json()["is_canonical_host"] is True
    for host in (f"{slug}.localhost", "principal.com.br"):
        body = domain.visit(host).json()
        assert not body["is_canonical_host"] and "www.principal.com.br" in body["canonical_url"]
    assert "www.principal.com.br" in panel.get("/context")["public_url"]

    # O endereço da plataforma volta a ser o principal quando o recurso sai do ar.
    panel.ok("PUT", "/modules/custom_domain", {"enabled": False})
    assert domain.visit(f"{slug}.localhost").json()["is_canonical_host"] is True
    assert f"{slug}.localhost" in domain.visit().json()["canonical_url"]
    assert panel.error("POST", f"{domain.url}/verify")[:2] == (403, "module_disabled")

    removed = panel.ok("DELETE", domain.url)
    assert [(x["kind"], x["is_primary"]) for x in removed["items"]] == [("platform", True)]
    assert domain.visit().status_code == domain.visit("principal.com.br").status_code == 404
    assert "domain.removed" in domain.history()


def test_platform_address_is_not_removable(world: World) -> None:
    panel = world.panel()
    platform = panel.get("/domains")["items"][0]
    for method, path in (("DELETE", ""), ("POST", "/verify")):
        if path:
            panel.ok("PUT", "/modules/custom_domain", {"enabled": True})
        error = panel.error(method, f"/domains/{platform['id']}{path}")
        assert error[:2] == (409, "platform_domain")


def test_deadlines(world: World, internet: Internet) -> None:
    domain = Domain(world, internet, "prazos.com.br")
    first = domain.record("TXT")["value"]
    domain.age(8)
    assert domain.check() == "failed"
    assert domain.item["reason"] == "txt_missing"
    # Quem perdeu o prazo não precisa trocar o registro.
    domain.panel.ok("POST", f"{domain.url}/verify")
    assert domain.item["checking"] and domain.record("TXT")["value"] == first
    domain.online()
    assert not domain.item["checking"]
    domain.panel.ok("POST", f"{domain.url}/make-primary")

    internet.a.clear()
    assert domain.check() == "degraded"
    # O DNS quebrado não leva junto quem abre o endereço do QuadraAI.
    slug = f"{domain.panel.arena.slug}.localhost"
    assert domain.visit(slug).json()["is_canonical_host"] is True
    assert datetime.fromisoformat(domain.item["deadline"]) > datetime.now(UTC) + timedelta(days=13)
    domain.point()
    assert domain.check() == "active"
    assert domain.visit(slug).json()["is_canonical_host"] is False

    internet.a.clear()
    domain.check()
    domain.age(15)
    assert domain.check() == "disabled"
    assert domain.item["reason"] == "not_pointing"
    assert not domain.item["is_primary"]
    # Voltar depois disso exige outra comprovação.
    domain.panel.ok("POST", f"{domain.url}/verify")
    domain.point()
    assert domain.record("TXT")["value"] != first
    assert domain.check() == "pending_verification"


def test_silent_dns_changes_nothing(world: World, internet: Internet) -> None:
    domain = Domain(world, internet, "silencio.com.br").online()
    internet.down = True
    domain.age(30)
    assert domain.check() == "active"


def test_certificate_that_never_comes_and_one_about_to_expire(
    world: World, internet: Internet, caplog: pytest.LogCaptureFixture
) -> None:
    domain = Domain(world, internet, "certificado.com.br")
    domain.prove()
    domain.point()
    assert domain.check() == "provisioning"
    domain.age(4)
    assert domain.check() == "failed"
    assert domain.item["reason"] == "certificate_missing"
    domain.panel.ok("POST", f"{domain.url}/verify")
    domain.certify(timedelta(days=10))
    assert domain.check() == "active"
    assert "certificate_expiring" in caplog.text


# Troca de dono ----------------------------------------------------------------------------


def test_domain_only_works_for_who_proves_it(world: World, internet: Internet) -> None:
    owner = Domain(world, internet, "disputa.com.br").online()
    other = Domain(world, internet, "disputa.com.br")
    assert owner.record("TXT")["value"] != other.record("TXT")["value"]
    other.certify()
    assert other.check() == "pending_verification"
    assert owner.visit().json()["slug"] == owner.panel.arena.slug

    # Os dois comprovam: continua com quem já usa, até o registro antigo sair.
    other.prove()
    assert other.check() == "pending_verification"
    assert (other.record("TXT")["state"], other.item["reason"]) == ("wrong", "in_use")
    assert owner.item["status"] == "active"

    # O domínio mudou de mãos.
    internet.txt["_quadraai-verify.disputa.com.br"] = {other.record("TXT")["value"]}
    assert other.check() == "active"
    assert other.visit().json()["slug"] == other.panel.arena.slug
    assert (owner.item["status"], owner.item["reason"]) == ("disabled", "transferred")
    assert owner.item["is_primary"] is False
    assert owner.history()[0] == "domain.disabled"
    assert other.panel.arena.slug not in str(owner.panel.get("/audit-logs"))


def test_blocked_by_the_platform_stays_blocked(world: World, internet: Internet) -> None:
    domain = Domain(world, internet, "bloqueado.com.br").online()
    world.client.post(
        f"/api/platform/domains/{domain.item['id']}/disable",
        headers=world.admin_headers, json={"reason": "Uso indevido"},
    )  # fmt: skip
    assert (domain.item["status"], domain.item["reason"]) == ("disabled", "blocked")
    for method, path in (("POST", "/verify"), ("DELETE", "")):
        assert domain.panel.error(method, domain.url + path)[:2] == (409, "domain_blocked")
    assert domain.check() == "disabled"


def test_change_during_the_check_is_not_overwritten(
    world: World, internet: Internet, monkeypatch: pytest.MonkeyPatch
) -> None:
    domain = Domain(world, internet, "corrida.com.br").online()
    item = domain.item

    def slow(hostname: str) -> tuple[set[str], set[str]]:
        # A plataforma bloqueia enquanto o DNS ainda responde.
        world.execute(
            "UPDATE tenant_domains SET status = 'disabled', last_error = 'blocked'"
            " WHERE hostname = :h", h=hostname,
        )  # fmt: skip
        return {IP}, set()

    monkeypatch.setattr(lookup, "addresses", slow)
    checks.check(domain.panel.arena.id, UUID(item["id"]))
    assert domain.item["reason"] == "blocked"


# Fila -------------------------------------------------------------------------------------


def test_worker_only_checks_what_is_due(world: World, internet: Internet) -> None:
    world.execute("UPDATE tenant_domains SET next_check_at = NULL")
    domain = Domain(world, internet, "fila.com.br")
    domain.prove()
    assert checks.check_due() == 2
    assert domain.item["status"] == "verified"
    assert checks.check_due() == 0
    domain.panel.ok("POST", f"{domain.url}/verify")
    assert domain.item["checking"]
    stop = threading.Event()
    thread = threading.Thread(target=runner.watch_domains, args=(stop,))
    thread.start()
    for _ in range(100):
        if not domain.item["checking"]:
            break
    stop.set()
    thread.join()
    assert not domain.item["checking"]


def test_check_requests_are_limited(world: World, internet: Internet) -> None:
    domain = Domain(world, internet, "insistente.com.br")
    url = f"{domain.url}/verify"
    codes = {domain.panel.call("POST", url).status_code for _ in range(31)}
    assert codes == {200, 429}


@pytest.mark.parametrize(
    "status,days,answer,expected",
    [
        ("pending_verification", 1, Answer("txt_missing", None, False),
         Step("pending_verification", "txt_missing")),
        ("verified", 400, Answer(None, "not_found", False), Step("verified")),
        ("provisioning", 0, Answer(None, "elsewhere", False), Step("verified")),
        # O certificado já existe: uma proibição nova só impediria a próxima emissão.
        ("active", 0, Answer(None, "caa", True), Step("active")),
        ("active", 0, Answer(None, "elsewhere", True), Step("degraded")),
        ("degraded", 13, Answer(None, "not_found", False), Step("degraded")),
        ("failed", 0, Answer(None, None, True), Step("failed")),
    ],
)  # fmt: skip
def test_lifecycle_rules(status: Any, days: int, answer: Answer, expected: Step) -> None:
    assert advance(status, timedelta(days=days), answer) == expected


def test_check_pace_and_expiry() -> None:
    assert next_check("pending_verification", timedelta(hours=1)) == timedelta(minutes=10)
    assert next_check("pending_verification", timedelta(days=2)) == timedelta(hours=1)
    assert next_check("failed", timedelta()) is None
    assert next_check("active", timedelta()) == timedelta(days=1)
    assert next_check("active", timedelta(), certificate_ok=False) == timedelta(minutes=15)
    start = datetime(2027, 1, 1, tzinfo=UTC)
    end = start + timedelta(days=64)
    assert not is_expiring(start, end, end - timedelta(days=17))
    assert is_expiring(start, end, end - timedelta(days=15))


# Rede -------------------------------------------------------------------------------------


ZONE = {
    ("longo.test.", "TXT"): ['"quadraai-verify=" "abc"', '"outro"'],
    ("www.zona.test.", "CNAME"): ["dominios.zona.test."],
    ("dominios.zona.test.", "A"): [IP],
    ("proibe.test.", "CAA"): ['0 issue "outra.example"'],
    ("aceita.proibe.test.", "CAA"): ['0 issue "letsencrypt.org; validationmethods=http-01"'],
    ("curinga.test.", "CAA"): ['0 issuewild ";"'],
}


@pytest.fixture
def dns_server(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    server.bind(("127.0.0.1", 0))

    def serve() -> None:
        while True:
            try:
                body, client = server.recvfrom(4096)
            except OSError:
                return
            query = dns.message.from_wire(body)
            asked = query.question[0]
            name, kind = asked.name.to_text(), asked.rdtype.name
            reply = dns.message.make_response(query)
            reply.flags |= dns.flags.RA
            if name == "quebrado.test.":
                reply.set_rcode(dns.rcode.SERVFAIL)
            elif not any(key[0] == name for key in ZONE):
                reply.set_rcode(dns.rcode.NXDOMAIN)
            if alias := ZONE.get((name, "CNAME")):
                reply.answer.append(dns.rrset.from_text(name, 60, "IN", "CNAME", *alias))
                name = alias[0]
            if found := ZONE.get((name, kind)):
                reply.answer.append(dns.rrset.from_text(name, 60, "IN", kind, *found))
            server.sendto(reply.to_wire(), client)

    threading.Thread(target=serve, daemon=True).start()
    monkeypatch.setattr(get_settings(), "dns_servers", f"127.0.0.1:{server.getsockname()[1]}")
    yield
    server.close()


def test_dns_answers(dns_server: None) -> None:
    assert lookup.texts("longo.test") == {"quadraai-verify=abc", "outro"}
    assert lookup.texts("nada.test") == set()
    assert lookup.addresses("www.zona.test") == ({IP}, set())
    assert lookup.addresses("nada.test") == (set(), set())
    assert lookup.may_issue("www.zona.test", "zona.test")
    assert not lookup.may_issue("www.proibe.test", "proibe.test")
    assert lookup.may_issue("www.aceita.proibe.test", "proibe.test")
    assert lookup.may_issue("www.curinga.test", "curinga.test")
    with pytest.raises(lookup.DnsUnavailable):
        lookup.texts("quebrado.test")


@contextmanager
def edge(folder: Path, names: list[str], days: int) -> Iterator[str]:
    """Uma borda com um certificado de teste."""
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject).issuer_name(subject).public_key(key.public_key())
        .serial_number(1).not_valid_before(now - timedelta(days=30))
        .not_valid_after(now + timedelta(days=days))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in names]), False)
        .sign(key, hashes.SHA256())
    )  # fmt: skip
    path = folder / "edge.pem"
    path.write_bytes(
        certificate.public_bytes(serialization.Encoding.PEM)
        + key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.load_cert_chain(path)
    server = socket.create_server(("127.0.0.1", 0))

    def serve() -> None:
        while True:
            try:
                raw, _ = server.accept()
                with context.wrap_socket(raw, server_side=True) as tls:
                    tls.recv(1)
            except ssl.SSLError, ConnectionError:
                continue
            except OSError:
                return

    threading.Thread(target=serve, daemon=True).start()
    yield f"127.0.0.1:{server.getsockname()[1]}"
    server.close()


def test_served_certificate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "edge_tls_verify", False)
    with edge(tmp_path, ["www.borda.test", "*.base.test"], 20) as address:
        monkeypatch.setattr(settings, "edge_tls_address", address)
        found = lookup.served_certificate("www.borda.test")
        assert found and (found.ends_at - datetime.now(UTC)).days in (19, 20)
        assert lookup.served_certificate("arena.base.test")
        assert lookup.served_certificate("www.outra.test") is None
        # Em produção, um certificado que o navegador recusaria não conta.
        monkeypatch.setattr(settings, "edge_tls_verify", True)
        assert lookup.served_certificate("www.borda.test") is None
    with edge(tmp_path, ["www.borda.test"], -1) as address:
        monkeypatch.setattr(settings, "edge_tls_address", address)
        monkeypatch.setattr(settings, "edge_tls_verify", False)
        assert lookup.served_certificate("www.borda.test") is None
    # Borda fora do ar.
    assert lookup.served_certificate("www.borda.test") is None
