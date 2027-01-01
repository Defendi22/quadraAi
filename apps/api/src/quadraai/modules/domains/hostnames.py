"""Regras puras de hostname (PLAN.md, seção 8.1)."""

import re
from functools import lru_cache

from publicsuffixlist import PublicSuffixList

RESERVED_SLUGS = frozenset(
    {
        "admin", "ajuda", "api", "app", "assets", "blog", "cdn", "conta", "console", "docs",
        "dominios", "email", "ftp", "help", "imap", "mail", "media", "ns1", "ns2", "painel",
        "plataforma", "pop", "quadraai", "smtp", "static", "status", "suporte", "support",
        "webmail", "www",
    }
)  # fmt: skip


def normalize_hostname(value: str) -> str | None:
    """Minúsculas, sem porta, sem ponto final e em punycode. None se for inválido."""
    host = value.strip().lower()
    if host.startswith("["):  # IPv6 literal nunca é domínio de arena
        return None
    host = host.split(":", 1)[0].removesuffix(".")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError:
        return None
    if not host or len(host) > 253 or any(c in host for c in "/ \\@"):
        return None
    return host


_LABEL = re.compile(r"(?!-)[a-z0-9-]{1,63}(?<!-)")
_INCOMPLETE = "Informe o domínio completo, como www.suaarena.com.br."


@lru_cache(maxsize=1)
def _suffixes() -> PublicSuffixList:
    return PublicSuffixList()


def root_of(hostname: str) -> str | None:
    """A parte que se registra: de www.arena.com.br, arena.com.br."""
    return _suffixes().privatesuffix(hostname)


def www_of(root: str) -> str:
    return f"www.{root}"


def parse_own(value: str, base_domain: str) -> str:
    """O endereço a cadastrar, a partir do que a pessoa digitou ou colou do navegador.

    O domínio sem prefixo vira www: a maioria dos provedores não aceita CNAME na raiz.
    """
    text = re.sub(r"^https?://", "", value.strip(), flags=re.IGNORECASE)
    hostname = normalize_hostname(re.split(r"[/?#]", text, maxsplit=1)[0])
    if hostname is None:
        raise ValueError(_INCOMPLETE)
    if hostname == base_domain or hostname.endswith(f".{base_domain}"):
        raise ValueError("Este endereço é do QuadraAI. Informe um domínio da arena.")
    labels = hostname.split(".")
    root = root_of(hostname)
    if root is None or labels[-1].isdigit() or not all(map(_LABEL.fullmatch, labels)):
        raise ValueError(_INCOMPLETE)
    return www_of(root) if hostname == root else hostname
