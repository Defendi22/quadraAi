"""Senhas, tokens e cifragem."""

import base64
import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key, load_pem_public_key

from quadraai.core.config import get_settings

# Quem decifra trata a recusa sem conhecer a biblioteca.
__all__ = ["InvalidToken"]

ALGORITHM = "EdDSA"
ISSUER = "quadraai"

_hasher = PasswordHasher()
# Usado quando o e-mail não existe, para o tempo de resposta não revelar isso.
_DUMMY_HASH = _hasher.hash(secrets.token_urlsafe(16))

# Lista curta de bloqueio. O comprimento mínimo faz a maior parte do trabalho.
_COMMON = (
    "1234567890", "0123456789", "password", "senha", "qwerty", "quadraai", "abcdef", "mudar123",
)  # fmt: skip


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except VerificationError, InvalidHashError:
        return False


def check_password_strength(password: str) -> str:
    if len(password) < 10:
        raise ValueError("Use pelo menos 10 caracteres.")
    lowered = password.lower()
    if len(set(lowered)) < 5 or any(
        lowered.replace(word, "").strip("0123456789!@#$%.") == "" for word in _COMMON
    ):
        raise ValueError("Essa senha é fácil de adivinhar. Escolha outra.")
    return password


def new_token() -> tuple[str, str]:
    """Devolve o token e o hash dele. Só o hash vai para o banco."""
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# JWT -------------------------------------------------------------------------------------


@dataclass(frozen=True)
class AccessClaims:
    user_id: UUID
    session_id: UUID


@lru_cache
def _signing_key() -> Ed25519PrivateKey:
    key = load_pem_private_key(get_settings().jwt_private_key_pem(), None)
    if not isinstance(key, Ed25519PrivateKey):
        raise TypeError("A chave do JWT precisa ser Ed25519.")
    return key


@lru_cache
def _verification_keys() -> dict[str, Ed25519PublicKey]:
    settings = get_settings()
    keys = {settings.jwt_kid: _signing_key().public_key()}
    for kid, pem in settings.jwt_previous_keys().items():
        key = load_pem_public_key(pem)
        if isinstance(key, Ed25519PublicKey):
            keys[kid] = key
    return keys


def _encode(audience: str, ttl: timedelta, claims: dict[str, str]) -> str:
    now = datetime.now(UTC)
    return jwt.encode(
        {"iss": ISSUER, "aud": audience, "iat": now, "exp": now + ttl, **claims},
        _signing_key(),
        ALGORITHM,
        {"kid": get_settings().jwt_kid},
    )


def _decode(audience: str, token: str) -> dict[str, str]:
    kid = jwt.get_unverified_header(token).get("kid", "")
    key = _verification_keys().get(kid)
    if key is None:
        raise jwt.InvalidKeyError("kid desconhecido")
    claims: dict[str, str] = jwt.decode(
        token,
        key,
        algorithms=[ALGORITHM],
        audience=audience,
        issuer=ISSUER,
        options={"require": ["exp", "iat", "sub"]},
    )
    return claims


def create_access_token(user_id: UUID, session_id: UUID) -> str:
    # Sem tenant nem permissões: ambos são conferidos no banco a cada requisição.
    ttl = timedelta(seconds=get_settings().access_token_seconds)
    return _encode("access", ttl, {"sub": str(user_id), "sid": str(session_id)})


def read_access_token(token: str) -> AccessClaims | None:
    try:
        claims = _decode("access", token)
        return AccessClaims(UUID(claims["sub"]), UUID(claims["sid"]))
    except jwt.PyJWTError, KeyError, ValueError:
        return None


def create_mfa_challenge(user_id: UUID) -> str:
    return _encode("mfa", timedelta(minutes=5), {"sub": str(user_id)})


def read_mfa_challenge(token: str) -> UUID | None:
    try:
        return UUID(_decode("mfa", token)["sub"])
    except jwt.PyJWTError, KeyError, ValueError:
        return None


# Cifragem de dados ------------------------------------------------------------------------


@lru_cache
def _fernet() -> MultiFernet:
    keys = get_settings().data_encryption_keys.get_secret_value().split(",")
    return MultiFernet([Fernet(key.strip()) for key in keys])


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(value: str) -> str:
    return _fernet().decrypt(value.encode()).decode()


def random_key() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
