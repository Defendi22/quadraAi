"""A reserva feita por quem visita a página da arena (PLAN.md, seções 11.1 e 11.9).

A arena vem sempre do endereço acessado. Sem login, a pessoa só alcança a própria reserva, pelo
segredo do link.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from uuid import UUID, uuid7

from sqlalchemy import func, select

from quadraai.core import idempotency, rate_limit, security
from quadraai.core.db import transaction
from quadraai.core.errors import ApiError, not_found
from quadraai.core.scope import Scope
from quadraai.modules.catalog import service as catalog
from quadraai.modules.customers import service as customers
from quadraai.modules.customers.models import Customer
from quadraai.modules.domains import service as domains
from quadraai.modules.finance import payments
from quadraai.modules.finance import service as finance
from quadraai.modules.reservations import service, states, tickets
from quadraai.modules.reservations.models import Reservation
from quadraai.modules.reservations.public_schemas import (
    BookingCourt,
    BookingModality,
    BookingOptionsOutput,
    ContactOutput,
    PaymentOption,
    PixOutput,
    PublicQuoteOutput,
    PublicReservationInput,
    PublicReservationOutput,
    PublicSlotInput,
)
from quadraai.modules.reservations.schemas import PriceItem, SlotInput
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.scheduling.availability import durations, occupied
from quadraai.modules.settings import entitlements, validators
from quadraai.modules.settings import service as settings

_HOUR = 60 * 60


@dataclass(frozen=True)
class Visit:
    scope: Scope
    arena_name: str
    contact: ContactOutput | None


@contextmanager
def _visit(raw_host: str | None, *, booking: bool = True) -> Iterator[Visit]:
    """A transação presa à arena do endereço. Quem já tem reserva entra mesmo com tudo fechado."""
    with transaction("api") as db:
        tenant = domains.open_address(db, raw_host).tenant
        scope = Scope(db, tenant.id, actor_id=None)
        if booking and (
            tenant.published_at is None
            or not entitlements.module_states(db, tenant.id)["online_booking"].operational
        ):
            raise ApiError(
                403, "booking_closed", "Esta arena não está recebendo reservas pela página."
            )
        yield Visit(scope, tenant.name, _contact(scope, tenant.name))


def _contact(scope: Scope, name: str) -> ContactOutput | None:
    _, arena = settings.get_settings(scope)
    if arena.whatsapp:
        message = f"Olá! Preciso de ajuda com uma reserva na {name}."
        href = validators.whatsapp_url(arena.whatsapp, message)
        return ContactOutput(label="Falar no WhatsApp", href=href)
    if arena.phone:
        label = f"Ligar para {validators.phone_label(arena.phone)}"
        return ContactOutput(label=label, href=f"tel:{arena.phone}")
    return None


def _slot(data: PublicSlotInput) -> SlotInput:
    return SlotInput(
        court_id=data.court_id, starts_at=data.starts_at, duration_minutes=data.duration_minutes
    )


# Escolher ---------------------------------------------------------------------------------


def options(raw_host: str | None) -> BookingOptionsOutput:
    """O que dá para reservar, e até quando."""
    with _visit(raw_host) as visit:
        scope = visit.scope
        timezone = scheduling.get_timezone(scope)
        today = service.db_now(scope.db).astimezone(timezone).date()
        plan = scheduling.load_plan(scope, today, today)
        courts = [court for court in plan.courts.values() if service.offered_online(court)]
        used = {modality for court in courts for modality in court.modality_ids}
        modalities = [
            row for row in catalog.list_modalities(scope) if row.is_active and row.id in used
        ]
        names = [row.id for row in modalities]
        ahead = max((court.rules["max_advance_days"] for court in courts), default=0)
        return BookingOptionsOutput(
            timezone=timezone.key,
            first_day=today,
            last_day=today + timedelta(days=ahead),
            modalities=[BookingModality(id=row.id, name=row.name) for row in modalities],
            courts=[
                BookingCourt(
                    id=court.id, name=court.name, durations=durations(court.rules),
                    modality_ids=[item for item in names if item in court.modality_ids],
                )
                for court in courts
                if court.modality_ids & set(names)
            ],
            contact=visit.contact,
        )  # fmt: skip


def availability(
    raw_host: str | None, day: date, modality_id: UUID, court_id: UUID | None, duration: int
) -> list[service.Slot]:
    with _visit(raw_host) as visit:
        return service.availability(
            visit.scope, day, modality_id=modality_id, court_id=court_id,
            duration_minutes=duration, online=True,
        ).slots  # fmt: skip


def quote(raw_host: str | None, ip: str | None, data: PublicSlotInput) -> PublicQuoteOutput:
    """Tudo o que a pessoa precisa saber antes de confirmar, com o bilhete para enviar."""
    with _visit(raw_host) as visit:
        scope = visit.scope
        rate_limit.hit("booking_quote", f"{scope.tenant_id}:{ip}", limit=200, window_seconds=600)
        catalog.require_modality(scope, data.modality_id)
        now = service.db_now(scope.db)
        offer = service.offer_for(scope, _slot(data), data.modality_id, now, online=True)
        service.accept(offer, None)
        court, period, rules = offer.court, offer.period, offer.court.rules
        whole = occupied(period, rules["buffer_minutes"])
        if service.busy_periods(scope, {court.id}, whole)[court.id]:
            raise service.slot_unavailable()
        modality = next(row for row in catalog.list_modalities(scope) if row.id == data.modality_id)
        cancel_until = period.starts_at - timedelta(minutes=rules["cancel_until_minutes"])
        total = offer.price.total_cents
        return PublicQuoteOutput(
            timezone=scheduling.get_timezone(scope).key,
            court_name=court.name,
            modality_name=modality.name,
            starts_at=period.starts_at,
            ends_at=period.ends_at,
            total_cents=total,
            deposit_cents=finance.deposit_cents(finance.get_settings(scope), total),
            price_lines=[
                PriceItem.model_validate(line) for line in service.price_lines(offer.price)
            ],
            answer_until=service.answer_until(rules, now, period.starts_at)
            if rules["requires_approval"]
            else None,
            cancel_until=cancel_until if cancel_until > now else None,
            payment_methods=_payment_options(scope),
            ticket=tickets.issue(scope.tenant_id),
            sends_email=_sends_email(scope),
            contact=visit.contact,
        )


def _sends_email(scope: Scope) -> bool:
    return entitlements.module_states(scope.db, scope.tenant_id)["auto_notifications"].operational


def _payment_options(scope: Scope) -> list[PaymentOption]:
    return [
        PaymentOption.model_validate(row, from_attributes=True)
        for row in finance.list_methods(scope)
        if row.is_active
    ]


# Reservar ---------------------------------------------------------------------------------


def create(raw_host: str | None, ip: str | None, data: PublicReservationInput) -> str:
    """Reserva ou pede, conforme a regra da quadra. Devolve o segredo do link."""
    if data.subject:
        # Sem dizer o motivo: quem lê isto é o autor do robô.
        raise ApiError(422, "form_expired", "Confira os dados e envie de novo.")
    with _visit(raw_host) as visit:
        scope = visit.scope
        key = tickets.read(scope.tenant_id, data.ticket)
        # Uma rede de celular põe muita gente no mesmo IP, então o limite por celular é o menor.
        arena = scope.tenant_id
        rate_limit.hit("booking_ip", f"{arena}:{ip}", limit=30, window_seconds=_HOUR)
        rate_limit.hit("booking_phone", f"{arena}:{data.customer.phone}", limit=8,
                       window_seconds=_HOUR)  # fmt: skip

        # Sem isto, a página serviria para encher a caixa de entrada de outra pessoa.
        email = data.customer.email if _sends_email(scope) else None
        if email:
            box = _mailbox(email)
            rate_limit.hit("booking_email", f"{arena}:{box}", limit=8, window_seconds=_HOUR)
            rate_limit.hit("booking_email_day", box, limit=20, window_seconds=24 * _HOUR)

        reservation_id = uuid7()
        claimed = idempotency.claim(
            scope.db, scope.tenant_id, "reservation:online", key,
            data.model_dump(mode="json", exclude={"ticket"}), reservation_id,
        )  # fmt: skip
        if claimed != reservation_id:
            return _token(scope, claimed)

        if data.payment_method not in {item.method for item in _payment_options(scope)}:
            raise ApiError(
                409, "payment_method_unavailable",
                "Esta forma de pagamento não é mais aceita. Escolha outra.",
            )  # fmt: skip
        token, token_hash = security.new_token()
        reservation = service.place(
            scope, reservation_id, _slot(data), data.modality_id,
            lambda court: _customer(scope, data, court.rules["max_open_per_customer"]),
            source="online", quoted_total_cents=data.quoted_total_cents,
            payment_method_key=data.payment_method, access_token_hash=token_hash,
            access_token_encrypted=security.encrypt(token),
        )  # fmt: skip
        customer = customers.get_customer(scope, reservation.customer_id)
        if customer.created_at > service.db_now(scope.db) - timedelta(days=1):
            # Celular inventado é sempre novo. Sem isto, um robô encheria a agenda de graça.
            rate_limit.hit("booking_newcomer", f"{arena}:{ip}", limit=20,
                           window_seconds=24 * _HOUR)  # fmt: skip
        if email != customer.email:
            # Ninguém confirmou que o endereço é do dono do celular, então ele vale só aqui.
            reservation.contact_email = email
        if customer.name.casefold() != data.customer.name.casefold():
            # O cadastro não muda pela página, mas a equipe precisa saber por quem esperar.
            reservation.customer_notes = f"Reservou como {data.customer.name}."
        return token


def _mailbox(email: str) -> str:
    """ana+1@ e ana+2@ caem na mesma caixa de entrada."""
    name, _, domain = email.casefold().rpartition("@")
    return f"{name.partition('+')[0]}@{domain}"


def _customer(scope: Scope, data: PublicReservationInput, max_open: int) -> Customer:
    customer = customers.for_visitor(scope, data.customer.name, data.customer.phone)
    waiting = scope.db.scalar(
        select(func.count())
        .select_from(Reservation)
        .where(
            Reservation.tenant_id == scope.tenant_id,
            Reservation.customer_id == customer.id,
            Reservation.source == "online",
            Reservation.status.in_(states.PENDING | {"confirmed"}),
            Reservation.ends_at > func.now(),
            ~func.coalesce(Reservation.expires_at <= func.now(), False),
        )
    )
    if customer.is_blocked or (waiting or 0) >= max_open:
        # A mesma resposta nos dois casos: quem digita o celular de outra pessoa não descobre
        # se ela está bloqueada nem se tem reservas.
        raise ApiError(
            403, "booking_refused",
            "Não dá para reservar com este celular pela página. Fale com a arena.",
        )  # fmt: skip
    return customer


def _token(scope: Scope, reservation_id: UUID) -> str:
    sealed = scope.db.scalars(
        select(Reservation.access_token_encrypted).where(
            Reservation.tenant_id == scope.tenant_id, Reservation.id == reservation_id
        )
    ).one()
    if sealed is None:
        raise not_found()
    return security.decrypt(sealed)


# Pelo link --------------------------------------------------------------------------------


def find(raw_host: str | None, token: str) -> PublicReservationOutput:
    with _visit(raw_host, booking=False) as visit:
        return _output(visit, _id(visit.scope, token))


def cancel(raw_host: str | None, token: str) -> PublicReservationOutput:
    """Repetir o cancelamento não é erro: a pessoa quer ver que está cancelada."""
    with _visit(raw_host, booking=False) as visit:
        scope = visit.scope
        row = service.locked(scope, _id(scope, token))
        if row.status != "cancelled":
            if not _can_cancel(row, service.db_now(scope.db)):
                raise ApiError(
                    409, "cancel_closed", "Não dá mais para cancelar pela página. Fale com a arena."
                )
            service.change_status(scope, row, "cancelled", "customer")
        return _output(visit, row.id)


def _id(scope: Scope, token: str) -> UUID:
    found = scope.db.scalar(
        select(Reservation.id).where(
            Reservation.tenant_id == scope.tenant_id,
            Reservation.access_token_hash == security.hash_token(token),
        )
    )
    if found is None:
        raise not_found()
    return found


def _cancel_until(row: Reservation) -> datetime:
    return row.starts_at - timedelta(minutes=row.policy_snapshot["cancel_until_minutes"])


def _status(row: Reservation, now: datetime) -> states.Status:
    """O que o relógio já decidiu, mesmo que o worker ainda não tenha gravado."""
    if row.expires_at and row.expires_at <= now:
        return "expired"
    return row.status  # type: ignore[return-value]


def _can_cancel(row: Reservation, now: datetime) -> bool:
    return states.customer_can_cancel(_status(row, now), row.starts_at, _cancel_until(row), now)


def _output(visit: Visit, reservation_id: UUID) -> PublicReservationOutput:
    scope = visit.scope
    row, court_name, modality_name, _ = service.get(scope, reservation_id)
    now = service.db_now(scope.db)
    status = _status(row, now)
    active = status in ("pending_approval", "confirmed")
    method = next(
        (item for item in _payment_options(scope) if item.method == row.payment_method_key), None
    )
    account = finance.get_settings(scope)
    # A chave só aparece com a reserva garantida: ninguém paga por um pedido que pode ser recusado.
    paid = payments.net_cents(scope, row.id)
    pays_by_pix = (
        status == "confirmed"
        and paid < row.total_cents
        and (row.payment_method_key == "pix" or paid < row.deposit_cents)
    )
    return PublicReservationOutput(
        code=row.code,
        status=status,
        timezone=scheduling.get_timezone(scope).key,
        court_name=court_name,
        modality_name=modality_name,
        starts_at=row.starts_at,
        ends_at=row.ends_at,
        total_cents=row.total_cents,
        deposit_cents=row.deposit_cents,
        paid_cents=paid,
        answer_until=row.expires_at if status == "pending_approval" else None,
        payment_method=method if active else None,
        pix=PixOutput(
            key=account.pix_key, key_type=account.pix_key_type, holder_name=account.pix_holder_name
        )
        if pays_by_pix and account.pix_key and account.pix_key_type and account.pix_holder_name
        else None,
        can_cancel=_can_cancel(row, now),
        cancel_until=_cancel_until(row),
        cancelled_by=row.cancelled_by_kind,
        contact=visit.contact,
    )
