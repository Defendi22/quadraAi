"""Regras puras de hostname (PLAN.md, seção 8.1)."""

RESERVED_SLUGS = frozenset(
    {
        "admin", "ajuda", "api", "app", "assets", "blog", "cdn", "conta", "console", "docs",
        "dominios", "email", "ftp", "help", "imap", "mail", "ns1", "ns2", "painel", "plataforma",
        "pop", "quadraai", "smtp", "static", "status", "suporte", "support", "webmail", "www",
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
