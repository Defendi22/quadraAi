"""O que a página pública pergunta e recebe. Nada aqui diz quem reservou."""

import datetime as dt
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from quadraai.core.schemas import Input, Output
from quadraai.modules.customers.schemas import Email, PersonName, Phone
from quadraai.modules.finance.schemas import Method, PixKeyType
from quadraai.modules.reservations.schemas import PriceItem, SlotOutput, SlotRequest
from quadraai.modules.reservations.states import Actor, Status

Token = Annotated[str, StringConstraints(min_length=20, max_length=100)]


# Entrada ----------------------------------------------------------------------------------


class PublicSlotInput(SlotRequest):
    modality_id: UUID


class VisitorInput(Input):
    name: PersonName
    phone: Phone
    # Recebe a confirmação e o lembrete, se a arena envia e-mails.
    email: Email | None = None


class PublicReservationInput(PublicSlotInput):
    # O que a tela mostrou. Se o preço mudou nesse meio tempo, a reserva não é feita.
    quoted_total_cents: Annotated[int, Field(ge=0)]
    payment_method: Method
    customer: VisitorInput
    policy_accepted: Literal[True]
    # Veio com o preço, em /reservations/quote. Vale por pouco tempo e cria uma reserva só.
    ticket: Annotated[str, StringConstraints(max_length=1000)]
    # Campo que ninguém vê. Só um programa que preenche tudo escreve nele.
    subject: Annotated[str, StringConstraints(max_length=1000)] = ""


class TokenInput(Input):
    """O segredo do link vai no corpo, para não aparecer em registros de acesso."""

    token: Token


# Saída ------------------------------------------------------------------------------------


class ContactOutput(Output):
    label: str
    href: str


class BookingModality(Output):
    id: UUID
    name: str


class BookingCourt(Output):
    id: UUID
    name: str
    modality_ids: list[UUID]
    # Em minutos, da menor para a maior.
    durations: list[int]


class BookingOptionsOutput(Output):
    timezone: str
    first_day: dt.date
    last_day: dt.date
    modalities: list[BookingModality]
    courts: list[BookingCourt]
    contact: ContactOutput | None


class PublicAvailabilityOutput(Output):
    slots: list[SlotOutput]


class PaymentOption(Output):
    method: Method
    instructions: str | None


class PublicQuoteOutput(Output):
    timezone: str
    court_name: str
    modality_name: str
    starts_at: dt.datetime
    ends_at: dt.datetime
    total_cents: int
    deposit_cents: int
    price_lines: list[PriceItem]
    # Preenchido quando a arena confirma cada pedido: até quando ela responde.
    answer_until: dt.datetime | None
    # Nulo quando o horário já está perto demais para cancelar pela página.
    cancel_until: dt.datetime | None
    payment_methods: list[PaymentOption]
    ticket: str
    # A arena envia e-mails, então vale a pena pedir o endereço.
    sends_email: bool
    contact: ContactOutput | None


class CreatedReservationOutput(Output):
    token: str


class PixOutput(Output):
    key: str
    key_type: PixKeyType
    holder_name: str


class PublicReservationOutput(Output):
    """A reserva para quem tem o link. Sem nome nem telefone, porque links são repassados."""

    code: str
    status: Status
    timezone: str
    court_name: str
    modality_name: str
    starts_at: dt.datetime
    ends_at: dt.datetime
    total_cents: int
    deposit_cents: int
    # O que a arena já registrou como recebido, menos o que devolveu.
    paid_cents: int
    answer_until: dt.datetime | None
    payment_method: PaymentOption | None
    pix: PixOutput | None
    can_cancel: bool
    # Até quando o cancelamento pela página é possível, mesmo que o prazo já tenha passado.
    cancel_until: dt.datetime
    cancelled_by: Actor | None
    contact: ContactOutput | None
