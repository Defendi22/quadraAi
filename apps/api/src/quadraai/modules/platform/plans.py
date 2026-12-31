"""Planos: preço, módulos e limites. Cada mudança vale na hora para as arenas do plano."""

import re
import unicodedata
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid7

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from quadraai.core.db import transaction
from quadraai.core.errors import invalid, not_found
from quadraai.modules.audit import service as audit
from quadraai.modules.platform.models import (
    Module,
    Plan,
    PlanLimit,
    PlanModule,
    Subscription,
    Tenant,
)
from quadraai.modules.platform.schemas import PlanInput, UpdatePlanInput
from quadraai.modules.settings.changes import check_version, diff, unique_name
from quadraai.modules.settings.entitlements import RELEASED


def _unique_plan() -> AbstractContextManager[None]:
    return unique_name("plans_name", "Já existe um plano com esse nome.")


@dataclass(frozen=True)
class PlanView:
    plan: Plan
    modules: list[str]
    limits: dict[str, int | None]
    # Arenas com o plano contratado.
    arenas: int


def _views(db: Session, plan_id: UUID | None = None) -> list[PlanView]:
    plans = select(Plan).order_by(Plan.position, Plan.name)
    modules = select(PlanModule).order_by(PlanModule.module_key)
    limits = select(PlanLimit)
    used = (
        select(Subscription.plan_id, func.count())
        .where(Subscription.status != "cancelled")
        .group_by(Subscription.plan_id)
    )
    if plan_id:
        plans = plans.where(Plan.id == plan_id)
        modules = modules.where(PlanModule.plan_id == plan_id)
        limits = limits.where(PlanLimit.plan_id == plan_id)
        used = used.where(Subscription.plan_id == plan_id)
    in_plan: dict[UUID, list[str]] = {}
    for link in db.scalars(modules):
        in_plan.setdefault(link.plan_id, []).append(link.module_key)
    by_plan: dict[UUID, dict[str, int | None]] = {}
    for limit in db.scalars(limits):
        by_plan.setdefault(limit.plan_id, {})[limit.limit_key] = limit.limit_value
    counts = {row[0]: row[1] for row in db.execute(used)}
    return [
        PlanView(plan, in_plan.get(plan.id, []), by_plan.get(plan.id, {}), counts.get(plan.id, 0))
        for plan in db.scalars(plans)
    ]


def list_plans() -> list[PlanView]:
    with transaction("platform") as db:
        return _views(db)


def list_modules() -> list[tuple[Module, bool]]:
    """Todos os módulos, com a informação de já terem sido lançados."""
    with transaction("platform") as db:
        rows = db.scalars(select(Module).order_by(Module.is_core.desc(), Module.name))
        return [(row, row.key in RELEASED) for row in rows]


def _check_modules(db: Session, keys: set[str]) -> None:
    known = {row.key: row for row in db.scalars(select(Module))}
    if keys - known.keys():
        raise invalid(modules="Escolha módulos da lista.")
    for key in sorted(keys):
        base = known[key].depends_on
        if base and base not in keys:
            raise invalid(modules=f"{known[key].name} precisa de {known[base].name} no plano.")


def _code(db: Session, name: str) -> str:
    """Identificador estável, que não muda quando o plano troca de nome."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    code = re.sub(r"[^a-z0-9]+", "-", plain).strip("-") or "plano"
    taken = db.scalar(select(Plan.id).where(Plan.code == code))
    return f"{code}-{uuid7().hex[-6:]}" if taken else code


def _fields(data: PlanInput) -> dict[str, Any]:
    return data.model_dump(include={"name", "description", "price_cents", "is_active"})


def create_plan(actor_id: UUID, data: PlanInput) -> PlanView:
    limits = data.limits.model_dump()
    with _unique_plan(), transaction("platform") as db:
        _check_modules(db, set(data.modules))
        last = db.scalar(select(func.max(Plan.position)))
        plan = Plan(
            id=uuid7(),
            code=_code(db, data.name),
            position=0 if last is None else last + 1,
            **_fields(data),
        )
        db.add(plan)
        db.flush()
        db.add_all(PlanModule(plan_id=plan.id, module_key=key) for key in set(data.modules))
        db.add_all(
            PlanLimit(plan_id=plan.id, limit_key=key, limit_value=value)
            for key, value in limits.items()
        )
        db.flush()
        audit.record(
            db, "plan.created", "plan", actor_kind="platform", actor_user_id=actor_id,
            entity_id=plan.id,
            changes=_fields(data) | {"modules": sorted(set(data.modules)), "limits": limits},
        )  # fmt: skip
        return _views(db, plan.id)[0]


def update_plan(actor_id: UUID, plan_id: UUID, data: UpdatePlanInput) -> PlanView:
    """Nada das arenas é apagado, e o preço já contratado não muda."""
    with _unique_plan(), transaction("platform") as db:
        # NO KEY UPDATE: um contrato que aponta para este plano não fica esperando por ele.
        plan = db.scalar(select(Plan).where(Plan.id == plan_id).with_for_update(key_share=True))
        if plan is None:
            raise not_found()
        check_version(plan.version, data.version)
        _check_modules(db, set(data.modules))
        before = _views(db, plan_id)[0]
        fields = _fields(data)
        limits = data.limits.model_dump()
        rights = diff(
            {"modules": sorted(before.modules), "limits": before.limits},
            {"modules": sorted(set(data.modules)), "limits": before.limits | limits},
        )
        changes = diff({key: getattr(plan, key) for key in fields}, fields) | rights
        if not changes:
            return before
        for key, value in fields.items():
            setattr(plan, key, value)
        plan.version += 1
        if "modules" in rights:
            db.execute(delete(PlanModule).where(PlanModule.plan_id == plan_id))
            db.add_all(PlanModule(plan_id=plan_id, module_key=key) for key in set(data.modules))
        if "limits" in rights:
            db.execute(
                delete(PlanLimit).where(
                    PlanLimit.plan_id == plan_id, PlanLimit.limit_key.in_(limits)
                )
            )
            db.add_all(
                PlanLimit(plan_id=plan_id, limit_key=key, limit_value=value)
                for key, value in limits.items()
            )
        db.flush()
        if rights:
            # O que as arenas do plano podem usar mudou, e a página pública depende disso.
            db.execute(
                update(Tenant)
                .where(
                    Tenant.id.in_(
                        select(Subscription.tenant_id).where(
                            Subscription.plan_id == plan_id, Subscription.status != "cancelled"
                        )
                    )
                )
                .values(config_version=Tenant.config_version + 1)
                .execution_options(synchronize_session=False)
            )
        audit.record(
            db, "plan.updated", "plan", actor_kind="platform", actor_user_id=actor_id,
            entity_id=plan_id, changes=changes,
        )  # fmt: skip
        db.expire_all()
        return _views(db, plan_id)[0]
