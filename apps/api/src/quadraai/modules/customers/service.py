"""Clientes finais (PLAN.md, seções 13.7 e 16.4).

A auditoria registra quais campos mudaram, nunca os valores: ela não pode ser apagada, então um
nome ou celular gravado ali sobreviveria à anonimização.
"""

import re
from collections.abc import Sequence
from contextlib import AbstractContextManager
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, func, or_, select, text, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.sql import ColumnElement

from quadraai.core.errors import ApiError, not_found
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.customers.models import Customer
from quadraai.modules.customers.schemas import CreateCustomerInput, UpdateCustomerInput
from quadraai.modules.settings.changes import check_version, unique_field

ANONYMOUS_NAME = "Cliente anonimizado"


def _record(scope: Scope, action: str, customer: Customer, fields: Sequence[str] = ()) -> None:
    # Sem ninguém da equipe, foi a própria pessoa, pela página.
    actor: audit.ActorKind = "staff" if scope.actor_id else "customer"
    audit.record(
        scope.db, f"customer.{action}", "customer", actor_kind=actor, tenant_id=scope.tenant_id,
        actor_user_id=scope.actor_id, entity_id=customer.id,
        changes={"fields": sorted(fields)} if fields else None,
    )  # fmt: skip


def _unique_phone() -> AbstractContextManager[None]:
    return unique_field("customers_phone", "phone", "Já existe um cliente com este telefone.")


def matches(search: str, *, contacts: bool = True) -> ColumnElement[bool]:
    """Todas as palavras no nome, em qualquer ordem, ou um trecho do e-mail ou do telefone.

    Sem contacts, só o nome: quem não pode ver um telefone também não pode descobri-lo buscando.
    """
    words = [
        Customer.name_key.like(func.concat("%", func.search_key(_literal(word)), "%"))
        for word in search.split()
    ]
    if not contacts:
        return and_(*words)
    found = [and_(*words), Customer.email.like(f"%{_literal(search.lower())}%")]
    digits = re.sub(r"\D", "", search)
    if digits and re.fullmatch(r"[\d\s()+.\-]+", search):
        found.append(Customer.phone.like(f"%{digits}%"))
    return or_(*found)


def _literal(value: str) -> str:
    """O que a pessoa digita é texto, e não um padrão do LIKE."""
    return re.sub(r"([\\%_])", r"\\\1", value)


def list_customers(
    scope: Scope, *, search: str, blocked: bool | None, cursor: UUID | None, limit: int
) -> list[Customer]:
    query = select(Customer).where(
        Customer.tenant_id == scope.tenant_id, Customer.anonymized_at.is_(None)
    )
    if search.strip():
        query = query.where(matches(search.strip()))
    if blocked is not None:
        query = query.where(Customer.is_blocked == blocked)
    if cursor:
        last = select(Customer.name_key, Customer.id).where(
            Customer.tenant_id == scope.tenant_id, Customer.id == cursor
        )
        query = query.where(tuple_(Customer.name_key, Customer.id) > last.scalar_subquery())
    return list(scope.db.scalars(query.order_by(Customer.name_key, Customer.id).limit(limit)))


def get_customer(scope: Scope, customer_id: UUID, *, lock: bool = False) -> Customer:
    query = select(Customer).where(
        Customer.tenant_id == scope.tenant_id, Customer.id == customer_id
    )
    customer = scope.db.scalar(query.with_for_update() if lock else query)
    if customer is None:
        raise not_found()
    return customer


def _check_not_anonymized(customer: Customer) -> None:
    if customer.anonymized_at:
        raise ApiError(
            409, "customer_anonymized", "Os dados deste cliente foram apagados e não voltam."
        )


def for_export(scope: Scope, customer_id: UUID, *, staff_only: bool) -> Customer:
    """O cliente cujos dados vão sair do painel. Registra quem levou e o quanto levou."""
    customer = get_customer(scope, customer_id)
    _check_not_anonymized(customer)
    _record(scope, "exported", customer, ["staff_only"] if staff_only else [])
    return customer


def _editable(scope: Scope, customer_id: UUID, version: int) -> Customer:
    customer = get_customer(scope, customer_id, lock=True)
    _check_not_anonymized(customer)
    check_version(customer.version, version)
    return customer


def create_customer(scope: Scope, data: CreateCustomerInput) -> Customer:
    values = data.model_dump(exclude={"marketing_consent"})
    customer = Customer(
        tenant_id=scope.tenant_id,
        marketing_consent_at=datetime.now(UTC) if data.marketing_consent else None,
        **values,
    )
    with _unique_phone():
        scope.db.add(customer)
        scope.db.flush()
    _record(scope, "created", customer)
    scope.db.refresh(customer)
    return customer


def for_visitor(scope: Scope, name: str, phone: str) -> Customer:
    """O cliente deste celular, travado, ou um novo, sem e-mail.

    Quem já existe não é alterado: qualquer um pode digitar o celular de outra pessoa.
    """
    created = scope.db.scalar(
        insert(Customer)
        .values(tenant_id=scope.tenant_id, name=name, phone=phone)
        .on_conflict_do_nothing(constraint="customers_phone")
        .returning(Customer.id)
    )
    customer = scope.db.scalars(
        select(Customer)
        .where(Customer.tenant_id == scope.tenant_id, Customer.phone == phone)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()
    if created:
        _record(scope, "created", customer)
    return customer


def update_customer(scope: Scope, customer_id: UUID, data: UpdateCustomerInput) -> Customer:
    """Salvar sem mudar nada não gera versão nem auditoria."""
    customer = _editable(scope, customer_id, data.version)
    values = data.values()
    consent = values.pop("marketing_consent", None)
    # A data é a de quando a pessoa aceitou, então salvar de novo não a renova.
    if consent is not None and consent != (customer.marketing_consent_at is not None):
        values["marketing_consent_at"] = datetime.now(UTC) if consent else None
    changed = [key for key, value in values.items() if getattr(customer, key) != value]
    if not changed:
        return customer
    for key in changed:
        setattr(customer, key, values[key])
    customer.version += 1
    with _unique_phone():
        scope.db.flush()
    if "is_blocked" in changed:
        changed.remove("is_blocked")
        _record(scope, "blocked" if customer.is_blocked else "unblocked", customer)
    if changed:
        _record(scope, "updated", customer, changed)
    return customer


def _has_recurring(scope: Scope, customer_id: UUID) -> bool:
    found: bool = scope.db.execute(
        text(
            "SELECT EXISTS (SELECT 1 FROM recurring_reservations r"
            " WHERE r.tenant_id = :t AND r.customer_id = :c AND r.ended_at IS NULL"
            " AND (r.ends_on IS NULL OR r.generated_until + 7 <= r.ends_on))"
        ),
        {"t": scope.tenant_id, "c": customer_id},
    ).scalar_one()
    return found


def anonymize_customer(scope: Scope, customer_id: UUID, version: int) -> Customer:
    """Apaga os dados pessoais e mantém o registro, para as reservas continuarem contando.

    Mudou aqui, mude também infrastructure/backup/sql/reanonymize.sql.
    """
    customer = _editable(scope, customer_id, version)
    # Sem isso, o sistema continuaria marcando jogos para quem pediu para sair.
    if _has_recurring(scope, customer.id):
        raise ApiError(
            409, "customer_has_recurring",
            "Este cliente tem horário fixo. Encerre o horário antes de apagar os dados.",
        )  # fmt: skip
    customer.name = ANONYMOUS_NAME
    customer.phone = customer.email = customer.notes = None
    customer.marketing_consent_at = None
    customer.is_blocked = False
    customer.anonymized_at = datetime.now(UTC)
    customer.version += 1
    # As anotações das reservas também podem falar da pessoa.
    scope.db.execute(
        text(
            "UPDATE reservations SET customer_notes = NULL, internal_notes = NULL,"
            " cancel_reason = NULL, contact_email = NULL WHERE tenant_id = :t AND customer_id = :c"
        ),
        {"t": scope.tenant_id, "c": customer.id},
    )
    scope.db.execute(
        text(
            "UPDATE payments p SET void_reason = NULL FROM reservations r"
            " WHERE p.tenant_id = :t AND r.tenant_id = :t AND r.id = p.reservation_id"
            " AND r.customer_id = :c AND p.void_reason IS NOT NULL"
        ),
        {"t": scope.tenant_id, "c": customer.id},
    )
    # A função confere no banco se a pessoa já foi anonimizada.
    scope.db.flush()
    scope.db.execute(text("SELECT forget_customer_reasons(:c)"), {"c": customer.id})
    _record(scope, "anonymized", customer)
    return customer
