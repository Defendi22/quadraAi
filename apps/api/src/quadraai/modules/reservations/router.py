import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query

from quadraai.core.errors import ApiError
from quadraai.modules.customers.models import Customer
from quadraai.modules.identity.dependencies import ClientInfo, TenantContext, require
from quadraai.modules.reservations import export, messages, public, recurring, service, states
from quadraai.modules.reservations.public_schemas import (
    BookingOptionsOutput,
    CreatedReservationOutput,
    PublicAvailabilityOutput,
    PublicQuoteOutput,
    PublicReservationInput,
    PublicReservationOutput,
    PublicSlotInput,
    TokenInput,
)
from quadraai.modules.reservations.schemas import (
    AvailabilityOutput,
    BlockInput,
    BlockOutput,
    CancelInput,
    CourtDurations,
    CreateRecurringInput,
    CreateReservationInput,
    CustomerChoice,
    CustomerExport,
    Day,
    DayOccupancy,
    EndRecurringInput,
    HistoryItem,
    OpenPeriodOutput,
    PriceItem,
    QuoteInput,
    QuoteOutput,
    RecurringDay,
    RecurringDetail,
    RecurringGame,
    RecurringOutput,
    RecurringPreview,
    RecurringSkipOutput,
    RecurringSlot,
    RejectInput,
    RescheduleInput,
    ReservationCustomer,
    ReservationDetail,
    ReservationOutput,
    ReservationPage,
    ScheduleCourt,
    ScheduleOutput,
    SeenSkipsInput,
    SlotInput,
    SlotOutput,
    UpdateReservationInput,
)

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["reservas"])
public_router = APIRouter(prefix="/api/public", tags=["público"])

# Definido só pelo Nginx e pelo SSR (ADR-008). O Host comum é ignorado.
TenantHost = Annotated[str | None, Header(alias="X-Tenant-Host", include_in_schema=False)]

ScheduleReader = Annotated[TenantContext, Depends(require("schedule.read"))]
Reader = Annotated[TenantContext, Depends(require("reservations.read"))]
Writer = Annotated[TenantContext, Depends(require("reservations.write"))]
Exporter = Annotated[TenantContext, Depends(require("customers.export"))]
Approver = Annotated[TenantContext, Depends(require("reservations.approve"))]
RecurringWriter = Annotated[
    TenantContext, Depends(require("reservations.write", module=recurring.MODULE))
]
IdempotencyKey = Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=100)]

# Cada ação fica com quem tem a permissão dela.
_PERMISSION: dict[states.Action, str] = {
    "approve": "reservations.approve",
    "reject": "reservations.approve",
    "cancel": "reservations.write",
    "reschedule": "reservations.write",
    "no_show": "reservations.write",
    "attended": "reservations.write",
}


def _person(ctx: TenantContext, customer: Customer) -> ReservationCustomer:
    can_see = "customers.read" in ctx.membership.permissions
    return ReservationCustomer(
        id=customer.id, name=customer.name, phone=customer.phone if can_see else None
    )


def _summary(ctx: TenantContext, view: service.ReservationView) -> ReservationOutput:
    row, court_name, modality_name, customer = view
    return ReservationOutput(
        id=row.id,
        code=row.code,
        court_id=row.court_id,
        court_name=court_name,
        modality_id=row.modality_id,
        modality_name=modality_name,
        customer=_person(ctx, customer),
        starts_at=row.starts_at,
        ends_at=row.ends_at,
        status=row.status,
        source=row.source,
        total_cents=row.total_cents,
        deposit_cents=row.deposit_cents,
        expires_at=row.expires_at,
        version=row.version,
    )


def _detail(ctx: TenantContext, reservation_id: UUID) -> ReservationDetail:
    view = service.get(ctx.scope, reservation_id)
    row = view[0]
    summary = _summary(ctx, view)
    return ReservationDetail(
        **summary.model_dump(),
        created_at=row.created_at,
        price_lines=[PriceItem.model_validate(line) for line in row.price_breakdown],
        payment_method=row.payment_method_key,
        customer_notes=row.customer_notes,
        internal_notes=row.internal_notes,
        cancel_reason=row.cancel_reason,
        recurring_id=row.recurring_id,
        free_cancel_until=row.starts_at
        - dt.timedelta(minutes=row.policy_snapshot["cancel_until_minutes"]),
        history=[
            HistoryItem(
                from_status=item.from_status,
                to_status=item.to_status,
                created_at=item.created_at,
                actor_kind=item.actor_kind,
                actor_name=actor_name,
                reason=item.reason,
                previous_starts_at=item.previous_period.lower if item.previous_period else None,
                previous_ends_at=item.previous_period.upper if item.previous_period else None,
                previous_court_name=court_name,
            )
            for item, actor_name, court_name in service.history(ctx.scope, reservation_id)
        ],
        actions=[
            action
            for action in states.actions(summary.status, row.starts_at, dt.datetime.now(dt.UTC))
            if _PERMISSION[action] in ctx.membership.permissions
        ],
        whatsapp_url=messages.whatsapp_url(
            ctx.scope,
            ctx.membership.tenant.name,
            view,
            with_link="reservations.write" in ctx.membership.permissions,
        )
        if "customers.read" in ctx.membership.permissions
        else None,
    )


def _check_new_customer(ctx: TenantContext, body: CustomerChoice) -> None:
    if body.new_customer and "customers.write" not in ctx.membership.permissions:
        raise ApiError(403, "permission_denied", "Seu acesso não permite cadastrar clientes.")


def _check_override(ctx: TenantContext, body: SlotInput) -> None:
    if body.override_rules and "reservations.override_rules" not in ctx.membership.permissions:
        raise ApiError(
            403, "permission_denied", "Seu acesso não permite reservar fora das regras da quadra."
        )


# Agenda -----------------------------------------------------------------------------------


@router.get("/schedule")
def get_schedule(
    ctx: ScheduleReader,
    first: Annotated[Day, Query(alias="from")],
    last: Annotated[Day, Query(alias="to")],
    court_id: UUID | None = None,
) -> ScheduleOutput:
    """Reservas, bloqueios e horário de cada quadra em até 14 dias, inclusive os dois extremos."""
    found = service.schedule(ctx.scope, first, last, court_id)
    return ScheduleOutput(
        timezone=found.timezone.key,
        courts=[
            ScheduleCourt(id=id, name=name, status=status) for id, name, status in found.courts
        ],
        open=[
            OpenPeriodOutput(court_id=court, starts_at=item.starts_at, ends_at=item.ends_at)
            for court, item in found.opened
        ],
        reservations=[_summary(ctx, view) for view in found.reservations],
        blocks=[BlockOutput.model_validate(block) for block in found.blocks],
    )


@router.get("/occupancy")
def get_occupancy(
    ctx: ScheduleReader,
    first: Annotated[Day, Query(alias="from")],
    last: Annotated[Day, Query(alias="to")],
) -> list[DayOccupancy]:
    """Reservas e ocupação de cada dia, em até 14 dias, inclusive os dois extremos."""
    return [DayOccupancy.model_validate(day) for day in service.occupancy(ctx.scope, first, last)]


@router.get("/availability")
def get_availability(
    ctx: ScheduleReader,
    date: dt.date,
    modality_id: UUID,
    court_id: UUID | None = None,
    duration: Annotated[int | None, Query(ge=5, le=1440)] = None,
) -> AvailabilityOutput:
    """Horários livres do dia, com preço. Não aplica a antecedência, que só vale para clientes."""
    found = service.availability(
        ctx.scope, date, modality_id=modality_id, court_id=court_id, duration_minutes=duration
    )
    return AvailabilityOutput(
        timezone=found.timezone.key,
        courts=[
            CourtDurations(court_id=court, durations=options)
            for court, options in found.durations.items()
        ],
        slots=[SlotOutput.model_validate(slot) for slot in found.slots],
    )


# Reservas ---------------------------------------------------------------------------------


@router.get("/reservations")
def list_reservations(
    ctx: Reader,
    status: Annotated[list[states.Status] | None, Query()] = None,
    customer_id: UUID | None = None,
    search: Annotated[str, Query(max_length=120)] = "",
    first: Annotated[Day | None, Query(alias="from")] = None,
    last: Annotated[Day | None, Query(alias="to")] = None,
    soonest: bool = False,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> ReservationPage:
    """Reservas pela data do jogo, da mais nova para a mais antiga. soonest inverte a ordem."""
    items = service.list_reservations(
        ctx.scope, statuses=status or [], customer_id=customer_id, search=search,
        search_contacts="customers.read" in ctx.membership.permissions, first=first, last=last,
        soonest=soonest, cursor=cursor, limit=limit,
    )  # fmt: skip
    return ReservationPage(
        items=[_summary(ctx, view) for view in items],
        next_cursor=items[-1][0].id if len(items) == limit else None,
    )


@router.post("/reservations", status_code=201)
def create_reservation(
    body: CreateReservationInput, ctx: Writer, idempotency_key: IdempotencyKey
) -> ReservationDetail:
    """Cria uma reserva confirmada. A mesma Idempotency-Key nunca cria duas."""
    _check_override(ctx, body)
    _check_new_customer(ctx, body)
    return _detail(ctx, service.create(ctx.scope, body, key=idempotency_key))


@router.post("/reservations/quote")
def quote_reservation(body: QuoteInput, ctx: Writer) -> QuoteOutput:
    """Preço de um horário e o que impede de reservar. Não grava nada."""
    _check_override(ctx, body)
    return QuoteOutput.model_validate(service.quote(ctx.scope, body))


@router.get("/reservations/{reservation_id}")
def get_reservation(reservation_id: UUID, ctx: Reader) -> ReservationDetail:
    """Uma reserva, com preço detalhado, histórico e o que dá para fazer com ela agora."""
    return _detail(ctx, reservation_id)


@router.patch("/reservations/{reservation_id}")
def update_reservation(
    reservation_id: UUID, body: UpdateReservationInput, ctx: Writer
) -> ReservationDetail:
    """Muda a anotação interna. Horário, quadra e situação têm rotas próprias."""
    service.update(ctx.scope, reservation_id, body)
    return _detail(ctx, reservation_id)


@router.post("/reservations/{reservation_id}/reschedule")
def reschedule_reservation(
    reservation_id: UUID, body: RescheduleInput, ctx: Writer
) -> ReservationDetail:
    """Troca o horário ou a quadra e recalcula o preço. O anterior fica no histórico."""
    _check_override(ctx, body)
    service.reschedule(ctx.scope, reservation_id, body)
    return _detail(ctx, reservation_id)


@router.post("/reservations/{reservation_id}/approve")
def approve_reservation(reservation_id: UUID, ctx: Approver) -> ReservationDetail:
    """Confirma um pedido."""
    service.act(ctx.scope, reservation_id, "approve")
    return _detail(ctx, reservation_id)


@router.post("/reservations/{reservation_id}/reject")
def reject_reservation(reservation_id: UUID, body: RejectInput, ctx: Approver) -> ReservationDetail:
    """Recusa um pedido e libera o horário."""
    service.act(ctx.scope, reservation_id, "reject", body.reason)
    return _detail(ctx, reservation_id)


@router.post("/reservations/{reservation_id}/cancel")
def cancel_reservation(reservation_id: UUID, body: CancelInput, ctx: Writer) -> ReservationDetail:
    """Cancela e libera o horário. O motivo fica no histórico."""
    service.act(ctx.scope, reservation_id, "cancel", body.reason)
    return _detail(ctx, reservation_id)


@router.post("/reservations/{reservation_id}/no-show")
def mark_no_show(reservation_id: UUID, ctx: Writer) -> ReservationDetail:
    """Registra que a pessoa não apareceu. Só depois do início."""
    service.act(ctx.scope, reservation_id, "no_show")
    return _detail(ctx, reservation_id)


@router.post("/reservations/{reservation_id}/attended")
def mark_attended(reservation_id: UUID, ctx: Writer) -> ReservationDetail:
    """Registra que a pessoa veio, ou corrige uma falta marcada por engano."""
    service.act(ctx.scope, reservation_id, "attended")
    return _detail(ctx, reservation_id)


# Dados da pessoa --------------------------------------------------------------------------


# É um GET para a arena suspensa também poder atender quem pede os próprios dados.
@router.get("/customers/{customer_id}/export")
def export_customer(customer_id: UUID, ctx: Exporter, staff_only: bool = False) -> CustomerExport:
    """Cadastro, reservas e horários fixos de um cliente. Fica registrado no histórico."""
    return export.customer_data(
        ctx.scope, ctx.membership.tenant.name, customer_id, staff_only=staff_only
    )


# Horário fixo -----------------------------------------------------------------------------


def _recurring(ctx: TenantContext, item: recurring.Item) -> RecurringOutput:
    row, court_name, modality_name, customer = item.view
    return RecurringOutput(
        id=row.id,
        court_id=row.court_id,
        court_name=court_name,
        modality_id=row.modality_id,
        modality_name=modality_name,
        customer=_person(ctx, customer),
        weekday=row.starts_on.isoweekday() % 7,
        start_minute=row.start_minute,
        duration_minutes=row.duration_minutes,
        price_cents=row.price_cents,
        starts_on=row.starts_on,
        ends_on=row.ends_on,
        active=item.active,
        next_starts_at=item.next_starts_at,
        skipped=[
            RecurringSkipOutput(date=skip.day, reason=skip.reason, seen=skip.seen)
            for skip in item.skips
        ],
    )


def _recurring_detail(ctx: TenantContext, recurring_id: UUID) -> RecurringDetail:
    found = recurring.get(ctx.scope, recurring_id)
    return RecurringDetail(
        **_recurring(ctx, found.item).model_dump(),
        price_lines=[PriceItem.model_validate(line) for line in found.item.view[0].price_breakdown],
        games=[
            RecurringGame(
                reservation_id=game.id,
                starts_at=game.starts_at,
                ends_at=game.ends_at,
                status=game.status,
            )
            for game in found.games
        ],
    )


# Consultar e encerrar continuam possíveis sem o módulo, porque os jogos já marcados continuam.
@router.get("/recurring")
def list_recurring(ctx: Reader) -> list[RecurringOutput]:
    """Os horários fixos em vigor, na ordem da semana."""
    return [_recurring(ctx, item) for item in recurring.list_active(ctx.scope)]


@router.post("/recurring", status_code=201)
def create_recurring(
    body: CreateRecurringInput, ctx: RecurringWriter, idempotency_key: IdempotencyKey
) -> RecurringDetail:
    """Cria o horário e os jogos das primeiras oito semanas. O sistema mantém essa janela."""
    _check_new_customer(ctx, body)
    return _recurring_detail(ctx, recurring.create(ctx.scope, body, key=idempotency_key))


@router.post("/recurring/preview")
def preview_recurring(body: RecurringSlot, ctx: RecurringWriter) -> RecurringPreview:
    """As datas das primeiras oito semanas, com o que impede cada uma. Não grava nada."""
    found = recurring.preview(ctx.scope, body)
    return RecurringPreview(
        price_cents=found.price_cents,
        price_lines=[PriceItem.model_validate(line) for line in found.price_lines],
        dates=[RecurringDay(date=item.day, problem=item.problem) for item in found.days],
    )


@router.get("/recurring/{recurring_id}")
def get_recurring(recurring_id: UUID, ctx: Reader) -> RecurringDetail:
    """Um horário fixo, em vigor ou não, com os jogos de hoje em diante."""
    return _recurring_detail(ctx, recurring_id)


@router.post("/recurring/{recurring_id}/skips/seen")
def mark_skips_seen(recurring_id: UUID, body: SeenSkipsInput, ctx: Writer) -> RecurringDetail:
    """Dispensa o aviso das datas puladas que a equipe já resolveu."""
    recurring.mark_seen(ctx.scope, recurring_id, body.dates)
    return _recurring_detail(ctx, recurring_id)


@router.post("/recurring/{recurring_id}/end")
def end_recurring(recurring_id: UUID, body: EndRecurringInput, ctx: Writer) -> RecurringDetail:
    """Encerra agora ou depois de uma data, e cancela os jogos que ficam de fora."""
    recurring.end(ctx.scope, recurring_id, body.ends_on)
    return _recurring_detail(ctx, recurring_id)


# Bloqueios --------------------------------------------------------------------------------


@router.post("/blocked-periods", status_code=201)
def create_blocked_periods(body: BlockInput, ctx: Writer) -> list[BlockOutput]:
    """Bloqueia uma, várias ou todas as quadras. Se uma tiver reserva, nenhuma é bloqueada."""
    return [BlockOutput.model_validate(block) for block in service.create_blocks(ctx.scope, body)]


@router.delete("/blocked-periods/{blocked_period_id}", status_code=204)
def delete_blocked_period(blocked_period_id: UUID, ctx: Writer) -> None:
    """Libera a quadra."""
    service.remove_block(ctx.scope, blocked_period_id)


# Página pública ---------------------------------------------------------------------------


@public_router.get("/booking")
def get_booking_options(host: TenantHost = None) -> BookingOptionsOutput:
    """Modalidades, quadras, durações e dias que a arena oferece pela página."""
    return public.options(host)


@public_router.get("/availability")
def get_public_availability(
    date: dt.date,
    modality_id: UUID,
    duration: Annotated[int, Query(ge=5, le=1440)],
    court_id: UUID | None = None,
    host: TenantHost = None,
) -> PublicAvailabilityOutput:
    """Só o que está livre, com preço. Não diz o que ocupa o resto."""
    slots = public.availability(host, date, modality_id, court_id, duration)
    return PublicAvailabilityOutput(slots=[SlotOutput.model_validate(slot) for slot in slots])


@public_router.post("/reservations/quote")
def quote_public_reservation(
    body: PublicSlotInput, client: ClientInfo, host: TenantHost = None
) -> PublicQuoteOutput:
    """Preço, prazo de cancelamento e formas de pagamento de um horário livre."""
    return public.quote(host, client.ip, body)


@public_router.post("/reservations", status_code=201)
def create_public_reservation(
    body: PublicReservationInput, client: ClientInfo, host: TenantHost = None
) -> CreatedReservationOutput:
    """Reserva ou envia o pedido. O mesmo bilhete nunca cria duas."""
    return CreatedReservationOutput(token=public.create(host, client.ip, body))


@public_router.post("/reservations/lookup")
def find_public_reservation(body: TokenInput, host: TenantHost = None) -> PublicReservationOutput:
    """A reserva de quem tem o link."""
    return public.find(host, body.token)


@public_router.post("/reservations/cancel")
def cancel_public_reservation(body: TokenInput, host: TenantHost = None) -> PublicReservationOutput:
    """Cancela pelo link, dentro do prazo que a pessoa aceitou."""
    return public.cancel(host, body.token)
