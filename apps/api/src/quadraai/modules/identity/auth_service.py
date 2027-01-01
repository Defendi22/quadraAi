"""Login, sessão, segundo fator e recuperação de senha (PLAN.md, seção 16.1)."""

import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid7

import pyotp
from sqlalchemy import select, text, update
from sqlalchemy.orm import Session

from quadraai.core import outbox, rate_limit, security
from quadraai.core.config import get_settings
from quadraai.core.db import set_context, transaction
from quadraai.core.errors import ApiError
from quadraai.modules.audit import service as audit
from quadraai.modules.identity.models import AuthSession, PlatformAdmin, User, UserToken

# Duas abas podem renovar ao mesmo tempo. Dentro desta janela, o reuso não é tratado como roubo.
ROTATION_GRACE = timedelta(seconds=10)
TOTP_STEP = 30
# Um erro é comum. No terceiro, o dono da conta é avisado de que alguém tem a senha dele.
FAILURES_TO_WARN = 3


@dataclass(frozen=True)
class Client:
    ip: str | None
    user_agent: str | None


@dataclass(frozen=True)
class IssuedSession:
    access_token: str
    refresh_token: str
    max_age: int


@dataclass(frozen=True)
class MfaRequired:
    challenge: str


def _invalid_credentials() -> ApiError:
    return ApiError(401, "invalid_credentials", "E-mail ou senha incorretos.")


def _session_expired() -> ApiError:
    return ApiError(401, "unauthenticated", "Sua sessão terminou. Entre de novo.")


def _issue(
    db: Session,
    user_id: UUID,
    client: Client,
    *,
    family_id: UUID | None = None,
    mfa_verified_at: datetime | None = None,
) -> IssuedSession:
    settings = get_settings()
    lifetime = (
        timedelta(hours=settings.platform_refresh_idle_hours)
        if mfa_verified_at
        else timedelta(days=settings.refresh_idle_days)
    )
    token, token_hash = security.new_token()
    session = AuthSession(
        id=uuid7(),
        user_id=user_id,
        family_id=family_id or uuid7(),
        refresh_token_hash=token_hash,
        expires_at=datetime.now(UTC) + lifetime,
        mfa_verified_at=mfa_verified_at,
        user_agent=(client.user_agent or "")[:300] or None,
        ip=client.ip,
    )
    db.add(session)
    db.flush()
    return IssuedSession(
        security.create_access_token(user_id, session.id), token, int(lifetime.total_seconds())
    )


def login(email: str, password: str, client: Client) -> IssuedSession | MfaRequired:
    with transaction("api") as db:
        found = db.execute(
            text("SELECT * FROM auth_find_user(:email)"), {"email": email.lower()}
        ).one_or_none()
    # A verificação é lenta de propósito, então acontece fora da transação.
    valid = security.verify_password(found.password_hash if found else None, password)
    if not found or not valid or found.status != "active":
        with transaction("api") as db:
            audit.record(db, "auth.login_failed", "user", actor_kind="system", ip=client.ip,
                         entity_id=found.id if found else None)  # fmt: skip
        raise _invalid_credentials()
    if found.is_platform_admin:
        return MfaRequired(security.create_mfa_challenge(found.id))
    return _complete_login(found.id, client, mfa=False)


def _complete_login(user_id: UUID, client: Client, *, mfa: bool) -> IssuedSession:
    now = datetime.now(UTC)
    with transaction("api", user_id=user_id) as db:
        db.execute(update(User).where(User.id == user_id).values(last_login_at=now))
        audit.record(db, "auth.login", "user", actor_kind="platform" if mfa else "staff",
                     actor_user_id=user_id, entity_id=user_id, ip=client.ip)  # fmt: skip
        return _issue(db, user_id, client, mfa_verified_at=now if mfa else None)


def login_with_totp(challenge: str, code: str, client: Client) -> IssuedSession:
    user_id = security.read_mfa_challenge(challenge)
    if user_id is None:
        raise ApiError(401, "mfa_expired", "O tempo para informar o código acabou. Entre de novo.")
    # Por pessoa: trocar de desafio ou de endereço não pode dar novas chances de adivinhar.
    rate_limit.hit("totp-user-day", str(user_id), limit=40, window_seconds=86400)
    attempt = rate_limit.hit("totp-user", str(user_id), limit=10, window_seconds=3600)
    with transaction("api", user_id=user_id) as db:
        admin = db.scalar(
            select(PlatformAdmin)
            .where(PlatformAdmin.user_id == user_id, PlatformAdmin.status == "active")
            .with_for_update()
        )
        if admin is None:
            raise _invalid_credentials()
        step = _matching_step(security.decrypt(admin.totp_secret_encrypted), code)
        accepted = step is not None and step > admin.totp_last_step
        if step is not None and accepted:
            admin.totp_last_step = step
        else:
            audit.record(db, "auth.totp_failed", "user", actor_kind="system", entity_id=user_id,
                         ip=client.ip)  # fmt: skip
            if attempt == FAILURES_TO_WARN:
                email = db.scalar(select(User.email).where(User.id == user_id))
                outbox.publish(db, "email.totp_failures", {"to": email})
    if not accepted:
        raise ApiError(401, "invalid_code", "Código incorreto ou já usado.")
    return _complete_login(user_id, client, mfa=True)


def _matching_step(secret: str, code: str) -> int | None:
    totp = pyotp.TOTP(secret)
    now = int(time.time())
    for offset in (0, -1, 1):
        moment = now + offset * TOTP_STEP
        if totp.verify(code, for_time=moment):
            return moment // TOTP_STEP
    return None


def refresh(token: str, client: Client) -> IssuedSession:
    token_hash = security.hash_token(token)
    reused_family: UUID | None = None
    now = datetime.now(UTC)
    with transaction("api") as db:
        user_id = db.scalar(text("SELECT auth_find_session(:hash)"), {"hash": token_hash})
        if user_id is None:
            raise _session_expired()
        set_context(db, user_id=user_id)
        current = db.scalar(
            select(AuthSession)
            .where(AuthSession.refresh_token_hash == token_hash)
            .with_for_update()
        )
        user = db.get(User, user_id)
        if (
            current is None
            or current.revoked_at
            or current.expires_at <= now
            or _too_long(current, now)
            or user is None
            or user.status != "active"
        ):
            raise _session_expired()
        if current.rotated_at and now - current.rotated_at > ROTATION_GRACE:
            reused_family = current.family_id
        else:
            current.rotated_at = current.rotated_at or now
            return _issue(
                db,
                user_id,
                client,
                family_id=current.family_id,
                mfa_verified_at=current.mfa_verified_at,
            )
    # Token já trocado reapareceu: pode ter sido copiado, então a família inteira cai.
    with transaction("api", user_id=user_id) as db:
        _revoke(db, AuthSession.family_id == reused_family)
        audit.record(db, "auth.refresh_reuse", "user", actor_kind="system",
                     entity_id=user_id, ip=client.ip)  # fmt: skip
    raise _session_expired()


def _too_long(session: AuthSession, now: datetime) -> bool:
    limit = timedelta(hours=get_settings().platform_session_hours)
    return session.mfa_verified_at is not None and now - session.mfa_verified_at > limit


def _revoke(db: Session, *conditions: object) -> None:
    db.execute(
        update(AuthSession)
        .where(AuthSession.revoked_at.is_(None), *conditions)  # type: ignore[arg-type]
        .values(revoked_at=datetime.now(UTC))
    )


def logout(token: str) -> None:
    token_hash = security.hash_token(token)
    with transaction("api") as db:
        user_id = db.scalar(text("SELECT auth_find_session(:hash)"), {"hash": token_hash})
        if user_id is None:
            return
        set_context(db, user_id=user_id)
        family = select(AuthSession.family_id).where(AuthSession.refresh_token_hash == token_hash)
        _revoke(db, AuthSession.family_id == family.scalar_subquery())


def active_session(db: Session, claims: security.AccessClaims) -> AuthSession | None:
    """Confere no banco se a sessão e o usuário seguem ativos."""
    return db.scalar(
        select(AuthSession)
        .join(User, User.id == AuthSession.user_id)
        .where(
            AuthSession.id == claims.session_id,
            AuthSession.user_id == claims.user_id,
            AuthSession.revoked_at.is_(None),
            User.status == "active",
        )
    )


def is_platform_session(claims: security.AccessClaims) -> bool:
    """Verdadeiro só para Super Admin ativo, em sessão aberta com segundo fator."""
    with transaction("api", user_id=claims.user_id) as db:
        session = active_session(db, claims)
        admin = db.scalar(
            select(PlatformAdmin.user_id).where(
                PlatformAdmin.user_id == claims.user_id, PlatformAdmin.status == "active"
            )
        )
        return admin is not None and session is not None and session.mfa_verified_at is not None


def confirm_password(user_id: UUID, password: str) -> None:
    """Nova confirmação de senha para ações críticas do console."""
    with transaction("api", user_id=user_id) as db:
        email = db.scalar(select(User.email).where(User.id == user_id))
        found = db.execute(text("SELECT * FROM auth_find_user(:email)"), {"email": email}).one()
    if not security.verify_password(found.password_hash, password):
        raise ApiError(
            403, "password_mismatch", "A senha não confere.",
            fields={"password": "A senha não confere."},
        )  # fmt: skip


def request_password_reset(email: str) -> None:
    """Não informa se o e-mail existe. A resposta é a mesma nos dois casos."""
    email = email.lower()
    with transaction("api") as db:
        found = db.execute(
            text("SELECT * FROM auth_find_user(:email)"), {"email": email}
        ).one_or_none()
        if found is None or found.status != "active":
            return
        set_context(db, user_id=found.id)
        now = datetime.now(UTC)
        # Os links anteriores seguem valendo até o prazo. Se caíssem aqui, qualquer um poderia
        # impedir outra pessoa de trocar a senha, só pedindo links em nome dela.
        token, token_hash = security.new_token()
        db.add(
            UserToken(
                purpose="password_reset",
                token_hash=token_hash,
                user_id=found.id,
                email=email,
                expires_at=now + timedelta(minutes=get_settings().password_reset_minutes),
            )
        )
        outbox.publish(
            db, "email.password_reset", {"to": email, "token_encrypted": security.encrypt(token)}
        )


def reset_password(token: str, password: str) -> None:
    now = datetime.now(UTC)
    new_hash = security.hash_password(password)
    with transaction("api") as db:
        found = db.execute(
            text("SELECT * FROM auth_find_token(:hash, 'password_reset')"),
            {"hash": security.hash_token(token)},
        ).one_or_none()
        if found is None:
            raise _invalid_link()
        set_context(db, user_id=found.user_id)
        record = db.get(UserToken, found.id, with_for_update=True)
        if record is None or record.used_at or record.expires_at <= now:
            raise _invalid_link()
        db.execute(
            update(UserToken)
            .where(UserToken.user_id == found.user_id, UserToken.used_at.is_(None))
            .values(used_at=now)
        )
        set_password_hash(db, found.user_id, new_hash)
        _revoke(db, AuthSession.user_id == found.user_id)
        audit.record(db, "auth.password_reset", "user", actor_kind="staff",
                     actor_user_id=found.user_id, entity_id=found.user_id)  # fmt: skip


def set_password_hash(db: Session, user_id: UUID, password_hash: str) -> None:
    db.execute(
        text("UPDATE users SET password_hash = :hash, updated_at = now() WHERE id = :id"),
        {"hash": password_hash, "id": user_id},
    )


def _invalid_link() -> ApiError:
    return ApiError(410, "invalid_link", "Este link expirou ou já foi usado. Peça um novo.")
