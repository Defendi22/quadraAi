"""O que a arena precisa criar no DNS, e o que ainda falta. Textos prontos para o painel."""

from dataclasses import dataclass
from typing import Literal, Protocol

from quadraai.core.config import get_settings
from quadraai.modules.domains.hostnames import root_of

PROOF_NAME = "_quadraai-verify"


def proof_host(hostname: str) -> str:
    """O TXT fica no domínio registrado: comprovar a raiz comprova tudo que está abaixo dela."""
    return f"{PROOF_NAME}.{root_of(hostname) or hostname}"


def proof_value(token: str) -> str:
    return f"quadraai-verify={token}"


@dataclass(frozen=True)
class Record:
    type: Literal["TXT", "CNAME", "A"]
    # Como a maioria dos provedores pede: sem repetir o domínio.
    name: str
    value: str
    purpose: str
    optional: bool
    state: Literal["ok", "waiting", "wrong"]
    message: str | None


class _Domain(Protocol):
    @property
    def hostname(self) -> str: ...
    @property
    def verification_token(self) -> str | None: ...
    @property
    def verified_at(self) -> object | None: ...
    @property
    def last_checked_at(self) -> object | None: ...
    @property
    def last_error(self) -> str | None: ...
    @property
    def pointing_error(self) -> str | None: ...
    @property
    def found_address(self) -> str | None: ...


_MISSING = "Ainda não encontramos este registro."
_PROOF = {
    "txt_missing": _MISSING,
    "txt_wrong": "Há um registro com este nome, mas com outro valor. Confira se copiou inteiro.",
    "in_use": "Outra arena do QuadraAI usa este domínio. Apague do DNS o registro antigo com este"
    " mesmo nome para continuar.",
}
_POINTING = {
    "not_found": _MISSING,
    "elsewhere": "Hoje ele leva a {found}. Troque pelo valor indicado. No Cloudflare, deixe o"
    " registro como “Somente DNS”.",
    "ipv6": "Apague o registro AAAA que leva a {found}. Ele manda parte das pessoas para outro"
    " lugar.",
    "caa": "O registro CAA do domínio não deixa emitir o certificado. Acrescente a ele:"
    ' 0 issue "letsencrypt.org".',
}


def _proof(domain: _Domain) -> Record:
    error = domain.last_error if domain.verified_at is None else None
    return Record(
        type="TXT",
        name=PROOF_NAME,
        value=proof_value(domain.verification_token or ""),
        purpose="Comprova que o domínio é da arena",
        optional=False,
        state="ok" if domain.verified_at else "waiting" if error in (None, "txt_missing")
        else "wrong",
        message=_PROOF.get(error or ""),
    )  # fmt: skip


def _pointing(
    domain: _Domain, kind: Literal["CNAME", "A"], name: str, value: str, purpose: str
) -> Record:
    error = domain.pointing_error
    message = _POINTING[error].format(found=domain.found_address) if error else None
    state: Literal["ok", "waiting", "wrong"] = "ok"
    if error or domain.last_checked_at is None:
        state = "waiting" if error in (None, "not_found") else "wrong"
    return Record(kind, name, value, purpose, kind == "A", state, message)


def records(domain: _Domain, root: _Domain | None) -> list[Record]:
    settings = get_settings()
    name = domain.hostname.removesuffix(f".{root_of(domain.hostname)}")
    found = [
        _proof(domain),
        _pointing(
            domain, "CNAME", name, settings.custom_domain_target,
            f"Leva {domain.hostname} à página da arena",
        ),
    ]  # fmt: skip
    if root:
        found.append(
            _pointing(
                root, "A", "@", settings.custom_domain_ip, f"Leva quem digita só {root.hostname}"
            )
        )
    return found
