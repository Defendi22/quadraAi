"""Os dados de uma pessoa, para entregar a ela quando pedir (PLAN.md, seção 16.4).

O que só a equipe vê fica de fora, a menos que alguém peça: são textos escritos sem esperar que o
cliente lesse. A resposta avisa quando algo ficou de fora.
"""

from datetime import date
from uuid import UUID
from zoneinfo import ZoneInfo

from quadraai.core.scope import Scope
from quadraai.modules.customers import service as customers
from quadraai.modules.finance import payments
from quadraai.modules.reservations import recurring, service
from quadraai.modules.reservations.models import RecurringReservation
from quadraai.modules.reservations.schemas import (
    CustomerExport,
    ExportedCustomer,
    ExportedPayment,
    ExportedRecurring,
    ExportedReservation,
)
from quadraai.modules.scheduling import service as scheduling


def customer_data(
    scope: Scope, arena_name: str, customer_id: UUID, *, staff_only: bool
) -> CustomerExport:
    customer = customers.for_export(scope, customer_id, staff_only=staff_only)
    timezone = scheduling.get_timezone(scope)
    reasons = service.reasons_of(scope, customer_id)
    views = service.of_customer(scope, customer_id)
    paid = payments.of_reservations(scope, [view[0].id for view in views])
    notes = {
        row.id: [
            *(note for note in (row.customer_notes, row.internal_notes) if note),
            *reasons.get(row.id, []),
        ]
        for row, *_ in views
    }
    hidden = bool(customer.notes or customer.is_blocked or any(notes.values()))
    return CustomerExport(
        arena_name=arena_name,
        timezone=str(timezone),
        exported_at=service.db_now(scope.db),
        customer=ExportedCustomer(
            name=customer.name,
            phone=customer.phone,
            email=customer.email,
            marketing_consent_at=customer.marketing_consent_at,
            created_at=customer.created_at,
            notes=customer.notes if staff_only else None,
            is_blocked=customer.is_blocked if staff_only else None,
        ),
        reservations=[
            ExportedReservation(
                code=row.code,
                court_name=court_name,
                modality_name=modality_name,
                starts_at=row.starts_at,
                ends_at=row.ends_at,
                status=row.status,
                source=row.source,
                total_cents=row.total_cents,
                deposit_cents=row.deposit_cents,
                payment_method=row.payment_method_key,
                contact_email=row.contact_email,
                payments=[ExportedPayment.model_validate(item) for item in paid[row.id]],
                created_at=row.created_at,
                cancelled_at=row.cancelled_at,
                staff_notes=notes[row.id] if staff_only else [],
            )
            for row, court_name, modality_name, _ in views
        ],
        recurring=[
            ExportedRecurring(
                court_name=court_name,
                modality_name=modality_name,
                weekday=row.starts_on.isoweekday() % 7,
                start_minute=row.start_minute,
                duration_minutes=row.duration_minutes,
                price_cents=row.price_cents,
                starts_on=row.starts_on,
                ends_on=_last_day(row, timezone),
            )
            for row, court_name, modality_name, _ in recurring.of_customer(scope, customer_id)
        ],
        staff_only_omitted=hidden and not staff_only,
    )


def _last_day(row: RecurringReservation, timezone: ZoneInfo) -> date | None:
    return row.ended_at.astimezone(timezone).date() if row.ended_at else row.ends_on
