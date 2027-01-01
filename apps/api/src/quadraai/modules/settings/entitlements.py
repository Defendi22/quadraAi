"""Módulos e limites efetivos do tenant (PLAN.md, seções 9.8 e 9.9).

Três perguntas separadas: está disponível, está ativado, está pronto para usar. A terceira é
sempre calculada a partir dos dados.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import ScalarSelect, func, or_, select, text
from sqlalchemy.orm import Session

from quadraai.core.errors import ApiError
from quadraai.modules.platform.models import (
    Module,
    PlanLimit,
    PlanModule,
    Subscription,
    TenantFeature,
    TenantModule,
)

LimitKey = Literal["active_courts", "staff_users"]
LIMIT_KEYS: tuple[LimitKey, ...] = ("active_courts", "staff_users")

# Módulos que já existem como produto. Os demais aparecem como "em breve", mesmo no plano.
RELEASED = frozenset(
    {
        "online_booking", "recurring", "staff", "finance", "auto_notifications", "custom_domain",
    }
)  # fmt: skip


@dataclass(frozen=True)
class Pending:
    code: str
    message: str


@dataclass(frozen=True)
class ModuleState:
    key: str
    name: str
    description: str
    depends_on: str | None
    # Módulos ativos que param se este for desativado.
    required_by: tuple[str, ...]
    available: bool
    enabled: bool
    # Disponível, ativado e com a dependência também em uso.
    effective: bool
    pending: tuple[Pending, ...]

    @property
    def operational(self) -> bool:
        return self.effective and not self.pending


@dataclass(frozen=True)
class ModuleFacts:
    """O que o banco sabe sobre um módulo, antes de qualquer regra."""

    key: str
    in_plan: bool
    exception: Literal["grant", "deny"] | None
    enabled: bool
    depends_on: str | None = None
    pending: tuple[Pending, ...] = ()
    name: str = ""
    description: str = ""


def evaluate(facts: Mapping[str, ModuleFacts]) -> dict[str, ModuleState]:
    """Regra pura dos três conceitos."""

    def available(item: ModuleFacts) -> bool:
        return item.exception == "grant" or (item.exception is None and item.in_plan)

    def effective(item: ModuleFacts) -> bool:
        if not (available(item) and item.enabled):
            return False
        return item.depends_on is None or effective(facts[item.depends_on])

    return {
        key: ModuleState(
            key=key,
            name=item.name,
            description=item.description,
            depends_on=item.depends_on,
            required_by=tuple(
                other.key for other in facts.values() if other.depends_on == key and other.enabled
            ),
            available=available(item),
            enabled=item.enabled,
            effective=effective(item),
            pending=item.pending,
        )
        for key, item in facts.items()
    }


# Pré-requisitos ---------------------------------------------------------------------------

# Uma consulta responde os pré-requisitos dos módulos e o checklist inicial. Modalidade, horário e
# preço precisam estar na mesma quadra, então o que falta é medido na mais próxima de ficar pronta.
_FACTS = text(
    """
    WITH ready AS (
      SELECT c.base_price_cents > 0 AS has_price,
        EXISTS (
          SELECT 1 FROM court_modalities x
          JOIN tenant_modalities m ON m.tenant_id = x.tenant_id AND m.id = x.modality_id
          WHERE x.tenant_id = :t AND x.court_id = c.id AND m.is_active
        ) AS has_modality,
        EXISTS (
          SELECT 1 FROM operating_hours h WHERE h.tenant_id = :t AND h.schedule_id = COALESCE(
            (SELECT s.id FROM operating_schedules s
             WHERE s.tenant_id = :t AND s.court_id = c.id),
            (SELECT s.id FROM operating_schedules s
             WHERE s.tenant_id = :t AND s.court_id IS NULL))
        ) AS has_hours
      FROM courts c
      WHERE c.tenant_id = :t AND c.status = 'active' AND c.archived_at IS NULL
    ), best AS (
      SELECT * FROM ready
      ORDER BY has_price::int + has_modality::int + has_hours::int DESC LIMIT 1
    )
    SELECT
      EXISTS (SELECT 1 FROM ready) AS active_court,
      COALESCE((SELECT has_modality FROM best), false) AS court_with_modality,
      COALESCE((SELECT has_hours FROM best), false) AS court_with_hours,
      COALESCE((SELECT has_price FROM best), false) AS court_with_price,
      EXISTS (
        SELECT 1 FROM tenant_payment_methods p WHERE p.tenant_id = :t AND p.is_active
      ) AS payment_method,
      EXISTS (
        SELECT 1 FROM tenant_settings s WHERE s.tenant_id = :t AND s.email IS NOT NULL
      ) AS contact_email,
      EXISTS (
        SELECT 1 FROM tenant_settings s
        WHERE s.tenant_id = :t AND s.city IS NOT NULL AND COALESCE(s.whatsapp, s.phone) IS NOT NULL
      ) AS contact_and_city,
      EXISTS (
        SELECT 1 FROM tenant_modalities m WHERE m.tenant_id = :t AND m.is_active
      ) AS active_modality,
      EXISTS (
        SELECT 1 FROM operating_schedules s
        JOIN operating_hours h ON h.tenant_id = s.tenant_id AND h.schedule_id = s.id
        WHERE s.tenant_id = :t AND s.court_id IS NULL
      ) AS arena_hours,
      EXISTS (
        SELECT 1 FROM tenant_branding b WHERE b.tenant_id = :t AND b.version > 1
      ) AS own_branding,
      EXISTS (
        SELECT 1 FROM tenants t WHERE t.id = :t AND t.published_at IS NOT NULL
      ) AS published
    """
)
_REQUIRES: dict[str, tuple[Pending, ...]] = {
    "online_booking": (
        Pending("court_with_modality", "Cadastre uma quadra ativa com uma modalidade."),
        Pending("court_with_hours", "Defina o horário de funcionamento de uma quadra ativa."),
        Pending("court_with_price", "Defina o preço por hora de uma quadra ativa."),
        # Quem reserva precisa escolher uma.
        Pending("payment_method", "Ative pelo menos uma forma de pagamento."),
    ),
    "recurring": (Pending("active_court", "Cadastre uma quadra ativa."),),
    "finance": (Pending("payment_method", "Ative pelo menos uma forma de pagamento."),),
    "auto_notifications": (
        Pending(
            "contact_email", "Informe o e-mail da arena, que recebe as respostas dos clientes."
        ),
    ),
}
_COMING_SOON = Pending("coming_soon", "Este recurso ainda não foi lançado.")


def setup_facts(db: Session, tenant_id: UUID) -> Mapping[str, bool]:
    return dict(db.execute(_FACTS, {"t": tenant_id}).one()._mapping)


def _pending(key: str, facts: Mapping[str, bool]) -> tuple[Pending, ...]:
    if key not in RELEASED:
        return (_COMING_SOON,)
    return tuple(item for item in _REQUIRES.get(key, ()) if not facts[item.code])


# Leitura ----------------------------------------------------------------------------------


def current_plan_id(db: Session, tenant_id: UUID) -> UUID | None:
    return db.scalar(
        select(Subscription.plan_id).where(
            Subscription.tenant_id == tenant_id, Subscription.status != "cancelled"
        )
    )


def _valid_exceptions(db: Session, tenant_id: UUID) -> list[TenantFeature]:
    # O relógio é o do banco, igual para todos os processos.
    return list(
        db.scalars(
            select(TenantFeature).where(
                TenantFeature.tenant_id == tenant_id,
                or_(TenantFeature.expires_at.is_(None), TenantFeature.expires_at > func.now()),
            )
        )
    )


def expired_exceptions(db: Session, tenant_id: UUID) -> int:
    """Muda no momento em que uma exceção vence, sem ninguém ter salvado nada."""
    return db.scalars(
        select(func.count()).where(
            TenantFeature.tenant_id == tenant_id, TenantFeature.expires_at <= func.now()
        )
    ).one()


def module_states(
    db: Session, tenant_id: UUID, *, with_pending: bool = True
) -> dict[str, ModuleState]:
    plan = select(PlanModule.module_key).where(PlanModule.plan_id == current_plan_id(db, tenant_id))
    in_plan = set(db.scalars(plan))
    exceptions = {x.module_key: x.effect for x in _valid_exceptions(db, tenant_id) if x.module_key}
    enabled = set(
        db.scalars(
            select(TenantModule.module_key).where(
                TenantModule.tenant_id == tenant_id, TenantModule.enabled
            )
        )
    )
    facts: Mapping[str, bool] = {}
    if with_pending:
        facts = setup_facts(db, tenant_id)
    return evaluate(
        {
            module.key: ModuleFacts(
                key=module.key,
                name=module.name,
                description=module.description,
                depends_on=module.depends_on,
                in_plan=module.key in in_plan,
                exception=exceptions.get(module.key),  # type: ignore[arg-type]
                enabled=module.key in enabled,
                pending=_pending(module.key, facts) if with_pending else (),
            )
            for module in db.scalars(select(Module).order_by(Module.is_core.desc(), Module.name))
        }
    )


def require_module(db: Session, tenant_id: UUID, key: str) -> None:
    """Barreira das rotas de um módulo."""
    state = module_states(db, tenant_id, with_pending=False)[key]
    if not state.available:
        raise ApiError(403, "module_not_in_plan", f"{state.name} não faz parte do seu plano.")
    if not state.effective:
        raise ApiError(403, "module_disabled", f"Ative {state.name} em Configurações para usar.")


def enabled_since(tenant_id: UUID, key: str) -> ScalarSelect[datetime]:
    """Quando o módulo foi ligado pela última vez, para usar dentro de outra consulta."""
    return (
        select(TenantModule.updated_at)
        .where(TenantModule.tenant_id == tenant_id, TenantModule.module_key == key)
        .scalar_subquery()
    )


# Limites ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class LimitState:
    key: LimitKey
    # Nulo é sem limite.
    limit: int | None
    used: int

    @property
    def reached(self) -> bool:
        return self.limit is not None and self.used >= self.limit


_USAGE: dict[LimitKey, str] = {
    "active_courts": "SELECT count(*) FROM courts"
    " WHERE tenant_id = :t AND status = 'active' AND archived_at IS NULL",
    # O convite em aberto ocupa a vaga, para o limite não estourar quando a pessoa aceitar.
    "staff_users": """SELECT
        (SELECT count(*) FROM tenant_users WHERE tenant_id = :t AND status = 'active')
      + (SELECT count(*) FROM user_tokens WHERE tenant_id = :t AND purpose = 'invitation'
           AND used_at IS NULL AND expires_at > now())""",
}
_REACHED: dict[LimitKey, str] = {
    "active_courts": "Seu plano permite {limit} quadras ativas. Desative uma ou mude de plano.",
    "staff_users": "Seu plano permite {limit} pessoas na equipe, com os convites em aberto.",
}


def limit_state(db: Session, tenant_id: UUID, key: LimitKey) -> LimitState:
    exception = next((x for x in _valid_exceptions(db, tenant_id) if x.limit_key == key), None)
    if exception:
        limit = exception.limit_value
    else:
        row = db.scalar(
            select(PlanLimit).where(
                PlanLimit.plan_id == current_plan_id(db, tenant_id), PlanLimit.limit_key == key
            )
        )
        # Sem assinatura ou sem linha no plano, nada pode ser criado.
        limit = row.limit_value if row else 0
    return LimitState(key, limit, db.scalar(text(_USAGE[key]), {"t": tenant_id}) or 0)


def require_room(db: Session, tenant_id: UUID, key: LimitKey) -> None:
    """Recusa mais um item quando o limite acabou. Quem chama já travou o tenant."""
    state = limit_state(db, tenant_id, key)
    if state.reached:
        raise ApiError(403, "plan_limit_reached", _REACHED[key].format(limit=state.limit))
