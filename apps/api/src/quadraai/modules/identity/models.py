from datetime import datetime
from uuid import UUID

from sqlalchemy import BigInteger
from sqlalchemy.dialects.postgresql import INET
from sqlalchemy.orm import Mapped, mapped_column

from quadraai.core.models import Base, IdMixin, TimestampMixin


class User(IdMixin, TimestampMixin, Base):
    """password_hash fica de fora: a API não tem privilégio para lê-lo."""

    __tablename__ = "users"

    email: Mapped[str]
    name: Mapped[str]
    status: Mapped[str] = mapped_column(default="active")
    email_verified_at: Mapped[datetime | None]
    last_login_at: Mapped[datetime | None]


class PlatformAdmin(TimestampMixin, Base):
    __tablename__ = "platform_admins"

    user_id: Mapped[UUID] = mapped_column(primary_key=True)
    totp_secret_encrypted: Mapped[str]
    totp_last_step: Mapped[int] = mapped_column(BigInteger, default=0)
    status: Mapped[str] = mapped_column(default="active")


class AuthSession(IdMixin, TimestampMixin, Base):
    __tablename__ = "auth_sessions"

    user_id: Mapped[UUID]
    family_id: Mapped[UUID]
    refresh_token_hash: Mapped[str]
    expires_at: Mapped[datetime]
    rotated_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
    mfa_verified_at: Mapped[datetime | None]
    user_agent: Mapped[str | None]
    ip: Mapped[str | None] = mapped_column(INET)


class UserToken(IdMixin, TimestampMixin, Base):
    __tablename__ = "user_tokens"

    purpose: Mapped[str]
    token_hash: Mapped[str]
    tenant_id: Mapped[UUID | None]
    user_id: Mapped[UUID | None]
    role_id: Mapped[UUID | None]
    email: Mapped[str]
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]


class Permission(Base):
    __tablename__ = "permissions"

    key: Mapped[str] = mapped_column(primary_key=True)
    description: Mapped[str]
    area: Mapped[str]


class Role(IdMixin, TimestampMixin, Base):
    __tablename__ = "roles"

    tenant_id: Mapped[UUID]
    key: Mapped[str | None]
    name: Mapped[str]
    is_locked: Mapped[bool] = mapped_column(default=False)
    version: Mapped[int] = mapped_column(default=1)


class RolePermission(Base):
    __tablename__ = "role_permissions"

    tenant_id: Mapped[UUID] = mapped_column(primary_key=True)
    role_id: Mapped[UUID] = mapped_column(primary_key=True)
    permission_key: Mapped[str] = mapped_column(primary_key=True)


class TenantUser(IdMixin, TimestampMixin, Base):
    __tablename__ = "tenant_users"

    tenant_id: Mapped[UUID]
    user_id: Mapped[UUID]
    role_id: Mapped[UUID]
    status: Mapped[str] = mapped_column(default="active")
