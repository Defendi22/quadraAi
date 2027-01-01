"""Vínculos, funções, convites e equipe."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid7

from sqlalchemy import ColumnElement, and_, delete, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from quadraai.core import outbox, security
from quadraai.core.config import get_settings
from quadraai.core.db import set_context, transaction
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.identity.auth_service import set_password_hash
from quadraai.modules.identity.models import (
    Permission,
    Role,
    RolePermission,
    TenantUser,
    User,
    UserToken,
)
from quadraai.modules.identity.permissions import ROLE_TEMPLATES
from quadraai.modules.identity.schemas import UpdateRoleInput
from quadraai.modules.platform.models import Tenant
from quadraai.modules.settings.changes import (
    check_version,
    diff,
    edit,
    lock_tenant,
    record,
    unique_name,
)
from quadraai.modules.settings.entitlements import require_room


@dataclass(frozen=True)
class Membership:
    tenant: Tenant
    role: Role
    permissions: frozenset[str]


# Vínculos ---------------------------------------------------------------------------------


def list_memberships(user_id: UUID) -> tuple[User, list[Tenant]]:
    with transaction("api", user_id=user_id) as db:
        user = db.scalars(select(User).where(User.id == user_id)).one()
        tenants = db.scalars(
            select(Tenant)
            .join(TenantUser, TenantUser.tenant_id == Tenant.id)
            .where(TenantUser.user_id == user_id, TenantUser.status == "active")
            .order_by(Tenant.name)
        )
        return user, list(tenants)


def load_membership(db: Session, tenant_id: UUID, user_id: UUID) -> Membership:
    """Confere o vínculo e só depois define o tenant na transação."""
    linked = db.scalar(
        select(TenantUser.role_id).where(
            TenantUser.tenant_id == tenant_id,
            TenantUser.user_id == user_id,
            TenantUser.status == "active",
        )
    )
    if linked is None:
        raise not_found()
    set_context(db, tenant_id=tenant_id)
    tenant = db.scalars(select(Tenant).where(Tenant.id == tenant_id)).one()
    if tenant.status == "cancelled":
        raise not_found()
    role = db.scalars(select(Role).where(Role.tenant_id == tenant_id, Role.id == linked)).one()
    return Membership(tenant, role, _role_permissions(db, tenant_id, role.id))


def _role_permissions(db: Session, tenant_id: UUID, role_id: UUID) -> frozenset[str]:
    return frozenset(
        db.scalars(
            select(RolePermission.permission_key).where(
                RolePermission.tenant_id == tenant_id, RolePermission.role_id == role_id
            )
        )
    )


def holders_of(scope: Scope, permission: str) -> list[UUID]:
    """Quem da equipe tem a permissão agora."""
    return list(
        scope.db.scalars(
            select(TenantUser.user_id)
            .join(
                RolePermission,
                and_(
                    RolePermission.tenant_id == TenantUser.tenant_id,
                    RolePermission.role_id == TenantUser.role_id,
                ),
            )
            .where(
                TenantUser.tenant_id == scope.tenant_id,
                TenantUser.status == "active",
                RolePermission.permission_key == permission,
            )
            .order_by(TenantUser.user_id)
        )
    )


# Funções ----------------------------------------------------------------------------------


def seed_roles(db: Session, tenant_id: UUID) -> dict[str, UUID]:
    """Copia os modelos de função para um tenant novo. Devolve os IDs por chave."""
    ids: dict[str, UUID] = {}
    for template in ROLE_TEMPLATES:
        role = Role(
            id=uuid7(),
            tenant_id=tenant_id,
            key=template.key,
            name=template.name,
            is_locked=template.is_locked,
        )
        db.add(role)
        ids[template.key] = role.id
    db.flush()
    db.add_all(
        RolePermission(tenant_id=tenant_id, role_id=ids[t.key], permission_key=permission)
        for t in ROLE_TEMPLATES
        for permission in t.permissions
    )
    return ids


def list_roles(db: Session, tenant_id: UUID) -> list[tuple[Role, list[str]]]:
    roles = db.scalars(select(Role).where(Role.tenant_id == tenant_id).order_by(Role.id))
    return [(role, sorted(_role_permissions(db, tenant_id, role.id))) for role in roles]


def list_permissions(db: Session) -> list[Permission]:
    return list(db.scalars(select(Permission).order_by(Permission.area, Permission.key)))


def _check_grant(scope: Scope, wanted: Sequence[str], actor_permissions: frozenset[str]) -> None:
    known = {item.key for item in list_permissions(scope.db)}
    if not set(wanted) <= known:
        raise invalid(permissions="Escolha permissões da lista.")
    if not set(wanted) <= actor_permissions:
        raise ApiError(403, "permission_denied", "Você só concede permissões que também tem.")


def _set_permissions(scope: Scope, role_id: UUID, wanted: Sequence[str]) -> None:
    scope.db.execute(
        delete(RolePermission).where(
            RolePermission.tenant_id == scope.tenant_id, RolePermission.role_id == role_id
        )
    )
    scope.db.add_all(
        RolePermission(tenant_id=scope.tenant_id, role_id=role_id, permission_key=key)
        for key in sorted(set(wanted))
    )
    scope.db.flush()


def create_role(scope: Scope, membership: Membership, name: str, wanted: Sequence[str]) -> Role:
    lock_tenant(scope)
    _check_grant(scope, wanted, membership.permissions)
    role = Role(id=uuid7(), tenant_id=scope.tenant_id, name=name)
    with unique_name("roles_tenant_id_name_key", "Já existe uma função com esse nome."):
        scope.db.add(role)
        scope.db.flush()
    _set_permissions(scope, role.id, wanted)
    changes = {"name": [None, name], "permissions": [[], sorted(set(wanted))]}
    record(scope, "role.created", "role", role.id, changes)
    return role


def _editable_role(scope: Scope, membership: Membership, role_id: UUID) -> Role:
    role = scope.db.scalar(
        select(Role)
        .where(Role.tenant_id == scope.tenant_id, Role.id == role_id)
        .execution_options(populate_existing=True)
    )
    if role is None:
        raise not_found()
    if role.is_locked:
        raise ApiError(403, "role_locked", "A função de proprietário tem sempre acesso total.")
    if role.id == membership.role.id:
        raise ApiError(403, "permission_denied", "Você não pode alterar a própria função.")
    _require_reach(scope.db, scope.tenant_id, role.id, membership.permissions)
    return role


def update_role(scope: Scope, membership: Membership, role_id: UUID, data: UpdateRoleInput) -> Role:
    lock_tenant(scope)
    role = _editable_role(scope, membership, role_id)
    check_version(role.version, data.version)
    values = data.values()
    current = sorted(_role_permissions(scope.db, scope.tenant_id, role.id))
    wanted = sorted(set(values.pop("permissions", current)))
    related = diff({"permissions": current}, {"permissions": wanted})
    if related:
        _check_grant(scope, wanted, membership.permissions)
        _set_permissions(scope, role.id, wanted)
    with unique_name("roles_tenant_id_name_key", "Já existe uma função com esse nome."):
        edit(
            scope, role, values, version=data.version, related=related,
            action="role.updated", entity_type="role", entity_id=role.id,
        )  # fmt: skip
    return role


def delete_role(scope: Scope, membership: Membership, role_id: UUID) -> None:
    lock_tenant(scope)
    role = _editable_role(scope, membership, role_id)
    if role.key:
        raise ApiError(409, "role_in_use", "Os modelos iniciais podem ser editados, não apagados.")
    # Convites antigos também citam a função. Os já usados ou vencidos perdem a serventia.
    scope.db.execute(
        delete(UserToken).where(
            UserToken.tenant_id == scope.tenant_id,
            UserToken.role_id == role.id,
            or_(UserToken.used_at.is_not(None), UserToken.expires_at <= func.now()),
        )
    )
    changes = {"name": [role.name, None]}
    try:
        scope.db.delete(role)
        scope.db.flush()
    except IntegrityError as error:
        raise ApiError(
            409, "role_in_use", "Há pessoas ou convites com esta função. Mude-os antes."
        ) from error
    record(scope, "role.deleted", "role", role_id, changes)


def _role_for_actor(
    db: Session, tenant_id: UUID, role_id: UUID, actor_permissions: frozenset[str]
) -> Role:
    role = db.scalar(select(Role).where(Role.tenant_id == tenant_id, Role.id == role_id))
    if role is None:
        raise ApiError(
            422, "validation_error", "Confira os campos destacados.",
            fields={"role_id": "Escolha uma função da lista."},
        )  # fmt: skip
    _require_reach(db, tenant_id, role.id, actor_permissions)
    return role


def _require_reach(
    db: Session, tenant_id: UUID, role_id: UUID, actor_permissions: frozenset[str]
) -> None:
    """Ninguém concede nem administra uma função com mais acesso que a própria."""
    if not _role_permissions(db, tenant_id, role_id) <= actor_permissions:
        raise ApiError(403, "permission_denied", "Essa função tem mais acesso que a sua.")


# Convites ---------------------------------------------------------------------------------


def _close_invitations(db: Session, tenant_id: UUID, email: str) -> None:
    db.execute(
        text(
            "UPDATE user_tokens SET used_at = now(), updated_at = now() WHERE tenant_id = :tenant"
            " AND email = :email AND purpose = 'invitation' AND used_at IS NULL"
        ),
        {"tenant": tenant_id, "email": email.lower()},
    )


def create_invitation(
    db: Session, tenant: Tenant, email: str, role_id: UUID
) -> tuple[UUID, datetime]:
    """Cria ou substitui o convite em aberto. O e-mail sai pelo worker."""
    email = email.lower()
    now = datetime.now(UTC)
    _close_invitations(db, tenant.id, email)
    token, token_hash = security.new_token()
    invitation = UserToken(
        id=uuid7(),
        purpose="invitation",
        token_hash=token_hash,
        tenant_id=tenant.id,
        role_id=role_id,
        email=email,
        expires_at=now + timedelta(days=get_settings().invitation_days),
    )
    db.add(invitation)
    db.flush()
    outbox.publish(
        db,
        "email.invitation",
        {"to": email, "tenant_name": tenant.name, "token_encrypted": security.encrypt(token)},
        tenant_id=tenant.id,
    )
    return invitation.id, invitation.expires_at


def invite_staff(
    db: Session,
    membership: Membership,
    actor_id: UUID,
    email: str,
    role_id: UUID,
) -> UserToken:
    tenant = membership.tenant
    lock_tenant(Scope(db, tenant.id, actor_id))
    role = _role_for_actor(db, tenant.id, role_id, membership.permissions)
    already = db.scalar(
        select(TenantUser.id)
        .join(User, User.id == TenantUser.user_id)
        .where(TenantUser.tenant_id == tenant.id, User.email == email.lower())
    )
    if already:
        raise ApiError(
            409, "already_member", "Essa pessoa já faz parte da equipe.",
            fields={"email": "Essa pessoa já faz parte da equipe."},
        )  # fmt: skip
    for replaced in db.scalars(
        select(UserToken.role_id).where(
            *_open_invitations(tenant.id), UserToken.email == email.lower()
        )
    ):
        _require_invitation_reach(db, membership, replaced)
    # Reenviar troca o convite em aberto da mesma pessoa, então a vaga dela não conta duas vezes.
    _close_invitations(db, tenant.id, email)
    require_room(db, tenant.id, "staff_users")
    invitation_id, _ = create_invitation(db, tenant, email, role_id)
    audit.record(
        db, "staff.invited", "invitation", actor_kind="staff", tenant_id=tenant.id,
        actor_user_id=actor_id, entity_id=invitation_id, changes={"role": role.name},
    )  # fmt: skip
    return db.scalars(select(UserToken).where(UserToken.id == invitation_id)).one()


def _open_invitations(tenant_id: UUID) -> list[ColumnElement[bool]]:
    return [
        UserToken.tenant_id == tenant_id,
        UserToken.purpose == "invitation",
        UserToken.used_at.is_(None),
    ]


def _require_invitation_reach(db: Session, membership: Membership, role_id: UUID | None) -> None:
    """Um convite de mais acesso não pode ser cancelado nem trocado por quem tem menos."""
    if role_id:
        _require_reach(db, membership.tenant.id, role_id, membership.permissions)


def revoke_invitation(
    db: Session, membership: Membership, actor_id: UUID, invitation_id: UUID
) -> None:
    tenant_id = membership.tenant.id
    invitation = db.scalar(
        select(UserToken)
        .where(*_open_invitations(tenant_id), UserToken.id == invitation_id)
        .with_for_update()
    )
    if invitation is None:
        raise not_found()
    _require_invitation_reach(db, membership, invitation.role_id)
    db.delete(invitation)
    audit.record(
        db, "staff.invitation_revoked", "invitation", actor_kind="staff", tenant_id=tenant_id,
        actor_user_id=actor_id, entity_id=invitation_id,
    )  # fmt: skip


@dataclass(frozen=True)
class InvitationPreview:
    tenant_name: str
    email: str
    has_account: bool


def _open_invitation(db: Session, token: str) -> UserToken:
    found = db.execute(
        text("SELECT * FROM auth_find_token(:hash, 'invitation')"),
        {"hash": security.hash_token(token)},
    ).one_or_none()
    if found is not None:
        set_context(db, tenant_id=found.tenant_id)
        invitation = db.get(UserToken, found.id, with_for_update=True)
        if (
            invitation is not None
            and invitation.used_at is None
            and invitation.expires_at > datetime.now(UTC)
        ):
            return invitation
    raise ApiError(410, "invalid_link", "Este convite expirou ou já foi usado. Peça um novo.")


def preview_invitation(token: str) -> InvitationPreview:
    with transaction("api") as db:
        invitation = _open_invitation(db, token)
        tenant = db.scalars(select(Tenant).where(Tenant.id == invitation.tenant_id)).one()
        found = db.execute(
            text("SELECT id FROM auth_find_user(:email)"), {"email": invitation.email}
        ).one_or_none()
        return InvitationPreview(tenant.name, invitation.email, found is not None)


def accept_invitation(token: str, name: str | None, password: str) -> None:
    """Quem já tem conta confirma a senha atual. Quem não tem cria a conta aqui."""
    with transaction("api") as db:
        invitation = _open_invitation(db, token)
        tenant_id, role_id = invitation.tenant_id, invitation.role_id
        if tenant_id is None or role_id is None:  # garantido por CHECK
            raise not_found()
        found = db.execute(
            text("SELECT * FROM auth_find_user(:email)"), {"email": invitation.email}
        ).one_or_none()
        if found:
            if found.status != "active" or not security.verify_password(
                found.password_hash, password
            ):
                raise ApiError(
                    401, "invalid_credentials", "A senha não confere.",
                    fields={"password": "A senha não confere."},
                )  # fmt: skip
            user_id = found.id
            set_context(db, user_id=user_id)
        else:
            if not name:
                raise ApiError(
                    422, "validation_error", "Confira os campos destacados.",
                    fields={"name": "Informe seu nome."},
                )  # fmt: skip
            try:
                security.check_password_strength(password)
            except ValueError as error:
                raise ApiError(
                    422, "validation_error", "Confira os campos destacados.",
                    fields={"password": str(error)},
                ) from error  # fmt: skip
            user_id = uuid7()
            set_context(db, user_id=user_id)
            db.add(
                User(
                    id=user_id,
                    email=invitation.email,
                    name=name,
                    email_verified_at=datetime.now(UTC),
                )
            )
            db.flush()
            set_password_hash(db, user_id, security.hash_password(password))
        invitation.used_at = datetime.now(UTC)
        db.flush()
        lock_tenant(Scope(db, tenant_id, user_id))
        owner = db.scalar(select(Role.id).where(Role.tenant_id == tenant_id, Role.key == "owner"))
        # O plano pode ter mudado depois do convite. O proprietário entra sempre, porque é ele
        # quem resolve isso.
        if role_id != owner:
            require_room(db, tenant_id, "staff_users")
        db.add(TenantUser(id=uuid7(), tenant_id=tenant_id, user_id=user_id, role_id=role_id))
        try:
            db.flush()
        except IntegrityError as error:
            raise ApiError(409, "already_member", "Você já faz parte desta equipe.") from error
        audit.record(
            db, "staff.joined", "user", actor_kind="staff", tenant_id=tenant_id,
            actor_user_id=user_id, entity_id=user_id,
        )  # fmt: skip


# Equipe -----------------------------------------------------------------------------------


@dataclass(frozen=True)
class StaffMember:
    membership: TenantUser
    user: User
    role: Role


def list_staff(db: Session, tenant_id: UUID) -> list[StaffMember]:
    rows = db.execute(
        select(TenantUser, User, Role)
        .join(User, User.id == TenantUser.user_id)
        .join(Role, (Role.id == TenantUser.role_id) & (Role.tenant_id == TenantUser.tenant_id))
        .where(TenantUser.tenant_id == tenant_id)
        .order_by(User.name)
    )
    return [StaffMember(membership, user, role) for membership, user, role in rows]


def list_invitations(db: Session, tenant_id: UUID) -> Sequence[UserToken]:
    return db.scalars(
        select(UserToken)
        .where(
            UserToken.tenant_id == tenant_id,
            UserToken.purpose == "invitation",
            UserToken.used_at.is_(None),
        )
        .order_by(UserToken.id)
    ).all()


def update_staff(
    db: Session,
    membership: Membership,
    actor_id: UUID,
    staff_id: UUID,
    *,
    role_id: UUID | None,
    status: str | None,
) -> StaffMember:
    tenant_id = membership.tenant.id
    # A trava também impede que duas mudanças simultâneas removam o último proprietário.
    lock_tenant(Scope(db, tenant_id, actor_id))
    target = db.scalar(
        select(TenantUser).where(TenantUser.id == staff_id, TenantUser.tenant_id == tenant_id)
    )
    if target is None:
        raise not_found()
    if target.user_id == actor_id:
        raise ApiError(403, "permission_denied", "Você não pode alterar o próprio acesso.")
    _require_reach(db, tenant_id, target.role_id, membership.permissions)

    changes: dict[str, list[str]] = {}
    if role_id and role_id != target.role_id:
        role = _role_for_actor(db, tenant_id, role_id, membership.permissions)
        changes["role_id"] = [str(target.role_id), str(role.id)]
        target.role_id = role.id
    if status and status != target.status:
        if status == "active":
            require_room(db, tenant_id, "staff_users")
        changes["status"] = [target.status, status]
        target.status = status
    if changes:
        db.flush()
        if not _active_owners(db, tenant_id):
            raise ApiError(
                409, "last_owner", "O estabelecimento precisa de pelo menos um proprietário ativo."
            )
        audit.record(
            db, "staff.updated", "staff", actor_kind="staff", tenant_id=tenant_id,
            actor_user_id=actor_id, entity_id=target.id, changes=changes,
        )  # fmt: skip
    return next(m for m in list_staff(db, tenant_id) if m.membership.id == staff_id)


def _active_owners(db: Session, tenant_id: UUID) -> int:
    return db.scalar(
        select(func.count())
        .select_from(TenantUser)
        .join(Role, (Role.id == TenantUser.role_id) & (Role.tenant_id == TenantUser.tenant_id))
        .where(
            TenantUser.tenant_id == tenant_id, TenantUser.status == "active", Role.key == "owner"
        )
    ) or 0  # fmt: skip
