"""Consultas à rede: DNS e certificado em uso. Nunca dentro de uma transação de banco.

Nada aqui abre uma conexão com o domínio da arena: só há consultas de DNS e uma conexão com a
própria borda.
"""

import socket
import ssl
from dataclasses import dataclass
from datetime import UTC, datetime

import dns.exception
import dns.nameserver
import dns.resolver
from cryptography import x509
from dns.rdtypes.ANY.CAA import CAA
from dns.rdtypes.ANY.TXT import TXT

from quadraai.core.config import get_settings

CERTIFICATE_ISSUER = "letsencrypt.org"


class DnsUnavailable(Exception):
    """O DNS não respondeu. É diferente de responder que o registro não existe."""


def _resolver() -> dns.resolver.Resolver:
    servers = [item.strip() for item in get_settings().dns_servers.split(",") if item.strip()]
    resolver = dns.resolver.Resolver(configure=not servers)
    if servers:
        addresses = [server.partition(":") for server in servers]
        resolver.nameservers = [
            dns.nameserver.Do53Nameserver(socket.gethostbyname(host), int(port or 53))
            for host, _, port in addresses
        ]
    resolver.lifetime = 6
    resolver.timeout = 2
    return resolver


def _records(name: str, kind: str) -> list[dns.rdata.Rdata]:
    try:
        return list(_resolver().resolve(name, kind, search=False))
    except dns.resolver.NXDOMAIN, dns.resolver.NoAnswer:
        return []
    except (dns.exception.DNSException, OSError) as error:
        raise DnsUnavailable(name) from error


def texts(name: str) -> set[str]:
    # O provedor pode dividir um valor longo em partes, que valem juntas.
    return {
        b"".join(record.strings).decode("ascii", "replace").strip()
        for record in _records(name, "TXT")
        if isinstance(record, TXT)
    }


def addresses(name: str) -> tuple[set[str], set[str]]:
    """Endereços IPv4 e IPv6, depois de seguir os CNAMEs."""
    return (
        {record.to_text() for record in _records(name, "A")},
        {record.to_text() for record in _records(name, "AAAA")},
    )


def may_issue(hostname: str, root: str) -> bool:
    """A CAA do domínio aceita a nossa autoridade certificadora? Sem CAA, qualquer uma pode."""
    name = hostname
    while True:
        # Vale o conjunto mais próximo do endereço (RFC 8659).
        if found := [item for item in _records(name, "CAA") if isinstance(item, CAA)]:
            issuers = [record.value for record in found if record.tag.lower() == b"issue"]
            names = {value.split(b";")[0].strip().decode("ascii", "replace") for value in issuers}
            return not issuers or CERTIFICATE_ISSUER in names
        if name == root:
            return True
        name = name.partition(".")[2]


@dataclass(frozen=True)
class Certificate:
    starts_at: datetime
    ends_at: datetime


def served_certificate(hostname: str) -> Certificate | None:
    """O certificado que quem abre o endereço recebe da borda. Nulo se não houver um válido."""
    settings = get_settings()
    host, _, port = settings.edge_tls_address.partition(":")
    context = ssl.create_default_context()
    if not settings.edge_tls_verify:
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    try:
        with (
            socket.create_connection((host, int(port or 443)), timeout=5) as raw,
            context.wrap_socket(raw, server_hostname=hostname) as tls,
        ):
            body = tls.getpeercert(binary_form=True)
    except OSError:  # inclui as falhas de TLS: sem certificado, a borda recusa a conexão
        return None
    found = x509.load_der_x509_certificate(body or b"")
    names = found.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    covered = set(names.get_values_for_type(x509.DNSName))
    if not covered & {hostname, f"*.{hostname.partition('.')[2]}"}:
        return None
    if found.not_valid_after_utc <= datetime.now(UTC):
        return None
    return Certificate(found.not_valid_before_utc, found.not_valid_after_utc)
