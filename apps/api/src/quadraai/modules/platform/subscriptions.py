"""Contrato de cada arena, mantido à mão até a cobrança automática (PLAN.md, RF-006 e RF-007).

A situação comercial não bloqueia a arena: quem faz isso é a suspensão, no console.
"""

from dataclasses import dataclass
from datetime import date
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, and_, case, func, or_, select
from sqlalchemy.orm import Session, undefer

from quadraai.core.db import transaction
from quadraai.core.errors import invalid, not_found
from quadraai.modules.audit import service as audit
from quadraai.modules.platform.locking import lock_tenant
from quadraai.modules.platform.models import Plan, Subscription, Tenant
from quadraai.modules.platform.schemas import SubscriptionInput
from quadraai.modules.settings.changes import check_version, diff

Situation = Literal["current", "overdue", "trialing", "trial_ended"]

# O dia vira à meia-noite da arena, não do servidor.
_today = func.date(func.timezone(Tenant.timezone, func.now()))

situation_now: ColumnElement[str] = case(
    (and_(Subscription.status == "trialing", Subscription.trial_ends_on < _today), "trial_ended"),
    (Subscription.status == "trialing", "trialing"),
    (
        or_(
            Subscription.status.in_(("past_due", "suspended")),
            Subscription.current_period_end < _today,
        ),
        "overdue",
    ),
    else_="current",
)
_OPEN = and_(Subscription.status != "cancelled", Tenant.status != "cancelled")


@dataclass(frozen=True)
class SubscriptionRow:
    tenant_id: UUID
    tenant_name: str
    tenant_slug: str
    tenant_status: str
    plan_name: str
    situation: str
    contracted_price_cents: int | None
    # O dia que importa agora: o fim do teste ou o próximo vencimento.
    due_on: date | None


@dataclass(frozen=True)
class Contract:
    subscription: Subscription
    situation: str


def current_contract(db: Session, tenant_id: UUID) -> Contract | None:
    row = db.execute(
        select(Subscription, situation_now)
        .options(undefer(Subscription.internal_note))
        .join(Tenant, Tenant.id == Subscription.tenant_id)
        .where(Subscription.tenant_id == tenant_id, Subscription.status != "cancelled")
    ).one_or_none()
    return Contract(row[0], row[1]) if row else None


def list_subscriptions(
    *, situation: Literal["current", "overdue", "trialing"] | None, offset: int, limit: int
) -> list[SubscriptionRow]:
    """Primeiro o que vence antes. Sem data fica no fim."""
    due_on = case(
        (Subscription.status == "trialing", Subscription.trial_ends_on),
        else_=Subscription.current_period_end,
    )
    query = (
        select(
            Tenant.id, Tenant.name, Tenant.slug, Tenant.status, Plan.name, situation_now,
            Subscription.contracted_price_cents, due_on,
        )
        .join(Tenant, Tenant.id == Subscription.tenant_id)
        .join(Plan, Plan.id == Subscription.plan_id)
        .where(_OPEN)
        .order_by(due_on.asc().nulls_last(), Tenant.name, Tenant.id)
        .offset(offset)
        .limit(limit)
    )  # fmt: skip
    if situation:
        wanted = ("trialing", "trial_ended") if situation == "trialing" else (situation,)
        query = query.where(situation_now.in_(wanted))
    with transaction("platform") as db:
        return [SubscriptionRow(*row) for row in db.execute(query)]


@dataclass(frozen=True)
class Metrics:
    # Soma dos preços contratados por mês. Testes e arenas suspensas ficam de fora.
    revenue_cents: int
    paying: int
    without_price: int
    current: int
    overdue: int
    trialing: int
    trial_ended: int


def metrics() -> Metrics:
    billed = and_(Tenant.status == "active", Subscription.status != "trialing")
    price = Subscription.contracted_price_cents

    def count(situation: Situation) -> ColumnElement[int]:
        return func.count().filter(situation_now == situation)

    query = (
        select(
            func.coalesce(func.sum(price).filter(billed), 0).label("revenue_cents"),
            func.count().filter(billed, price > 0).label("paying"),
            func.count().filter(billed, price.is_(None)).label("without_price"),
            count("current").label("current"),
            count("overdue").label("overdue"),
            count("trialing").label("trialing"),
            count("trial_ended").label("trial_ended"),
        )
        .select_from(Subscription)
        .join(Tenant, Tenant.id == Subscription.tenant_id)
        .where(_OPEN)
    )
    with transaction("platform") as db:
        return Metrics(**db.execute(query).one()._mapping)


def update_subscription(tenant_id: UUID, actor_id: UUID, data: SubscriptionInput) -> None:
    """Vale na hora. Nada é apagado: o que passar do novo limite só não pode crescer."""
    with transaction("platform", tenant_id=tenant_id) as db:
        tenant = lock_tenant(db, tenant_id)
        row = db.scalar(
            select(Subscription)
            .options(undefer(Subscription.internal_note))
            .where(Subscription.tenant_id == tenant_id, Subscription.status != "cancelled")
        )
        if row is None:
            raise not_found()
        check_version(row.version, data.version)
        if data.status == "trialing" and data.trial_ends_on is None:
            raise invalid(trial_ends_on="Informe até quando vai o teste.")
        plan = db.get(Plan, data.plan_id)
        changed_plan = data.plan_id != row.plan_id
        # Plano fora de venda continua valendo para quem já o tem.
        if plan is None or (changed_plan and not plan.is_active):
            raise invalid(plan_id="Escolha um plano da lista.")
        values: dict[str, Any] = data.model_dump(exclude={"version", "plan_id", "internal_note"})
        changes = diff({key: getattr(row, key) for key in values}, values)
        if changed_plan:
            before = db.scalars(select(Plan.name).where(Plan.id == row.plan_id)).one()
            changes = {"plan": [before, plan.name]} | changes
        new_note = data.internal_note != row.internal_note
        if not changes and not new_note:
            return
        for key, value in values.items():
            setattr(row, key, value)
        row.plan_id = plan.id
        row.internal_note = data.internal_note
        row.version += 1
        if changed_plan:
            tenant.config_version += 1
        if changes:
            audit.record(
                db, "tenant.plan_changed" if changed_plan else "tenant.subscription_changed",
                "tenant", actor_kind="platform", tenant_id=tenant_id, actor_user_id=actor_id,
                entity_id=tenant_id, changes=changes,
            )  # fmt: skip
        if new_note:
            # Sem tenant_id: o histórico da arena não mostra nem que a observação existe.
            audit.record(
                db, "tenant.note_changed", "tenant", actor_kind="platform",
                actor_user_id=actor_id, entity_id=tenant_id,
            )  # fmt: skip
