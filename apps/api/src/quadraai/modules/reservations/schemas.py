import datetime as dt
from typing import Annotated, Self
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, Field, StringConstraints, model_validator

from quadraai.core.schemas import Input, Output
from quadraai.modules.customers.schemas import Email, PersonName, Phone
from quadraai.modules.finance.schemas import EntryKind, Method
from quadraai.modules.reservations.states import Action, Actor, Source, Status


def _in_range[T: dt.date](value: T) -> T:
    # Longe disso, somar a duração ou trocar o fuso estoura o calendário do Python.
    if not 2020 <= value.year < 2100:
        raise ValueError("Escolha uma data mais próxima.")
    return value


Moment = Annotated[AwareDatetime, AfterValidator(_in_range)]
Day = Annotated[dt.date, AfterValidator(_in_range)]
Duration = Annotated[int, Field(ge=5, le=1440)]
Reason = Annotated[str, StringConstraints(min_length=2, max_length=300)]
InternalNotes = Annotated[str, StringConstraints(max_length=1000)]
Version = Annotated[int, Field(ge=1)]


# Entrada ----------------------------------------------------------------------------------


class SlotRequest(Input):
    """Quadra e horário pedidos."""

    court_id: UUID
    starts_at: Moment
    duration_minutes: Duration


class SlotInput(SlotRequest):
    """O pedido da equipe."""

    # Aceita horário fechado e qualquer duração. Exige a permissão reservations.override_rules.
    override_rules: bool = False


class QuoteInput(SlotInput):
    modality_id: UUID
    # Ao reagendar, a própria reserva não conta como conflito.
    reservation_id: UUID | None = None


class NewCustomerInput(Input):
    name: PersonName
    phone: Phone | None = None
    email: Email | None = None


class CustomerChoice(Input):
    """Quem já é cliente ou alguém novo, nunca os dois."""

    customer_id: UUID | None = None
    new_customer: NewCustomerInput | None = None

    @model_validator(mode="after")
    def _one_customer(self) -> Self:
        if (self.customer_id is None) == (self.new_customer is None):
            raise ValueError("Escolha um cliente ou cadastre um novo.")
        return self


class CreateReservationInput(CustomerChoice, SlotInput):
    modality_id: UUID
    # O que a tela mostrou. Se o preço mudou nesse meio tempo, a reserva não é feita.
    quoted_total_cents: Annotated[int, Field(ge=0)] | None = None
    internal_notes: InternalNotes | None = None


class RescheduleInput(SlotInput):
    version: Version
    quoted_total_cents: Annotated[int, Field(ge=0)] | None = None


class RecurringSlot(Input):
    """Um horário por semana, a partir do primeiro jogo."""

    court_id: UUID
    modality_id: UUID
    starts_on: Day
    start_minute: Annotated[int, Field(ge=0, le=1439)]
    duration_minutes: Duration
    # Nulo não tem fim marcado.
    ends_on: Day | None = None


class CreateRecurringInput(CustomerChoice, RecurringSlot):
    # As datas em conflito que a equipe viu e aceitou pular.
    skip: list[dt.date] = Field(default_factory=list, max_length=60)
    quoted_price_cents: Annotated[int, Field(ge=0)] | None = None


class EndRecurringInput(Input):
    # Nulo encerra agora e cancela todos os jogos à frente.
    ends_on: Day | None = None


class SeenSkipsInput(Input):
    # Só as que a pessoa viu: a rotina pode pular outra nesse meio tempo.
    dates: Annotated[list[dt.date], Field(min_length=1, max_length=60)]


class CancelInput(Input):
    reason: Reason


class RejectInput(Input):
    reason: Reason | None = None


class UpdateReservationInput(Input):
    version: Version
    internal_notes: InternalNotes | None


class BlockInput(Input):
    # Nulo bloqueia a arena toda.
    court_ids: Annotated[list[UUID], Field(min_length=1, max_length=200)] | None = None
    starts_at: Moment
    ends_at: Moment
    reason: Annotated[str, StringConstraints(min_length=2, max_length=120)]


# Saída ------------------------------------------------------------------------------------


class ReservationCustomer(Output):
    id: UUID
    name: str
    # Nulo também para quem não pode ver clientes.
    phone: str | None


class ReservationOutput(Output):
    id: UUID
    code: str
    court_id: UUID
    court_name: str
    modality_id: UUID
    modality_name: str
    customer: ReservationCustomer
    starts_at: dt.datetime
    ends_at: dt.datetime
    status: Status
    source: Source
    total_cents: int
    deposit_cents: int
    # Até quando um pedido espera resposta.
    expires_at: dt.datetime | None
    version: int


class ReservationPage(Output):
    items: list[ReservationOutput]
    next_cursor: UUID | None


class PriceItem(Output):
    name: str
    minutes: int
    # Por hora.
    price_cents: int


class HistoryItem(Output):
    from_status: Status | None
    to_status: Status
    created_at: dt.datetime
    actor_kind: Actor
    actor_name: str | None
    reason: str | None
    # Preenchidos quando mudou de horário ou de quadra.
    previous_starts_at: dt.datetime | None
    previous_ends_at: dt.datetime | None
    previous_court_name: str | None


class ReservationDetail(ReservationOutput):
    created_at: dt.datetime
    price_lines: list[PriceItem]
    payment_method: str | None
    customer_notes: str | None
    internal_notes: str | None
    cancel_reason: str | None
    # O horário fixo que gerou esta reserva.
    recurring_id: UUID | None
    # Até quando o cliente cancela sozinho, pela política que ele aceitou.
    free_cancel_until: dt.datetime
    history: list[HistoryItem]
    # O que esta pessoa pode fazer agora.
    actions: list[Action]
    # Conversa com o cliente, com a mensagem pronta. Nulo para quem não vê clientes ou sem celular.
    whatsapp_url: str | None


class RecurringDay(Output):
    date: dt.date
    # Por que não dá para jogar nesta data. Vazio quando dá.
    problem: str | None


class RecurringPreview(Output):
    # Por jogo. É o preço de hoje e vale enquanto o horário durar.
    price_cents: int
    price_lines: list[PriceItem]
    dates: list[RecurringDay]


class RecurringSkipOutput(Output):
    date: dt.date
    reason: str
    # A equipe já sabe. As outras foram puladas sozinhas, e alguém precisa falar com o cliente.
    seen: bool


class RecurringOutput(Output):
    id: UUID
    court_id: UUID
    court_name: str
    modality_id: UUID
    modality_name: str
    customer: ReservationCustomer
    # 0 é domingo.
    weekday: int
    start_minute: int
    duration_minutes: int
    price_cents: int
    starts_on: dt.date
    ends_on: dt.date | None
    active: bool
    next_starts_at: dt.datetime | None
    # De hoje em diante.
    skipped: list[RecurringSkipOutput]


class RecurringGame(Output):
    reservation_id: UUID
    starts_at: dt.datetime
    ends_at: dt.datetime
    status: Status


class RecurringDetail(RecurringOutput):
    price_lines: list[PriceItem]
    # De hoje em diante, com os cancelados.
    games: list[RecurringGame]


class ExportedCustomer(Output):
    name: str
    phone: str | None
    email: str | None
    marketing_consent_at: dt.datetime | None
    created_at: dt.datetime
    # Nulos quando o que é só da equipe ficou de fora.
    notes: str | None
    is_blocked: bool | None


class ExportedPayment(Output):
    kind: EntryKind
    method: Method
    amount_cents: int
    paid_on: dt.date


class ExportedReservation(Output):
    code: str
    court_name: str
    modality_name: str
    starts_at: dt.datetime
    ends_at: dt.datetime
    status: Status
    source: Source
    total_cents: int
    deposit_cents: int
    payment_method: str | None
    # O e-mail informado na reserva, quando não é o do cadastro.
    contact_email: str | None
    payments: list[ExportedPayment]
    created_at: dt.datetime
    cancelled_at: dt.datetime | None
    # Anotações e motivos de cancelamento ou recusa.
    staff_notes: list[str]


class ExportedRecurring(Output):
    court_name: str
    modality_name: str
    # 0 é domingo.
    weekday: int
    start_minute: int
    duration_minutes: int
    price_cents: int
    starts_on: dt.date
    ends_on: dt.date | None


class CustomerExport(Output):
    arena_name: str
    timezone: str
    exported_at: dt.datetime
    customer: ExportedCustomer
    # Da mais nova para a mais antiga.
    reservations: list[ExportedReservation]
    recurring: list[ExportedRecurring]
    # Existe algo que só a equipe vê e não está aqui.
    staff_only_omitted: bool


class QuoteOutput(Output):
    total_cents: int
    deposit_cents: int
    price_lines: list[PriceItem]
    # Por que não dá para reservar. Vazio quando dá.
    problem: str | None
    # A duração ou o horário fogem das regras, e quem tem permissão pode seguir assim mesmo.
    can_override: bool


class SlotOutput(Output):
    court_id: UUID
    starts_at: dt.datetime
    ends_at: dt.datetime
    total_cents: int


class CourtDurations(Output):
    court_id: UUID
    durations: list[int]


class AvailabilityOutput(Output):
    timezone: str
    # As durações que cada quadra aceita.
    courts: list[CourtDurations]
    slots: list[SlotOutput]


class BlockOutput(Output):
    id: UUID
    court_id: UUID
    starts_at: dt.datetime
    ends_at: dt.datetime
    reason: str


class ScheduleCourt(Output):
    id: UUID
    name: str
    status: str


class OpenPeriodOutput(Output):
    court_id: UUID
    starts_at: dt.datetime
    ends_at: dt.datetime


class DayOccupancy(Output):
    date: dt.date
    reservations: int
    # Do tempo que dava para vender. Nulo quando nenhuma quadra abre.
    percent: int | None


class ScheduleOutput(Output):
    """A agenda de um período curto, com o que ocupa e quando cada quadra abre."""

    timezone: str
    courts: list[ScheduleCourt]
    open: list[OpenPeriodOutput]
    reservations: list[ReservationOutput]
    blocks: list[BlockOutput]
