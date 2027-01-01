import datetime as dt
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from quadraai.core.schemas import Input, Output
from quadraai.modules.notifications.options import Event, Key

# Por que os e-mails não estão saindo.
Blocker = Literal["not_in_plan", "module_off", "no_email"]


# retrying: o servidor de e-mail falhou, e o envio será repetido. refused: o endereço não recebe.
Outcome = Literal["queued", "retrying", "sent", "refused", "failed", "skipped"]


class UpdateOptionInput(Input):
    enabled: bool
    # Só o lembrete tem.
    hours_before: Annotated[int, Field(ge=1, le=72)] | None = None
    note: Annotated[str, StringConstraints(min_length=2, max_length=300)] | None = None


class OptionOutput(Output):
    key: Key
    enabled: bool
    locked: bool
    hours_before: int | None
    accepts_note: bool
    note: str | None


class NotificationSettingsOutput(Output):
    # Nulo quando tudo está pronto para enviar.
    blocker: Blocker | None
    # Recebe os avisos da equipe e as respostas dos clientes.
    arena_email: str | None
    options: list[OptionOutput]


class NotificationOutput(Output):
    id: UUID
    event: Event
    created_at: dt.datetime
    read: bool
    # Um dos dois.
    reservation_id: UUID | None
    recurring_id: UUID | None
    customer_name: str
    court_name: str
    # O horário atual da reserva. Nulo no horário fixo.
    starts_at: dt.datetime | None


class NotificationPage(Output):
    items: list[NotificationOutput]
    next_cursor: UUID | None


class UnreadOutput(Output):
    unread: int


class ReadInput(Input):
    # O aviso mais novo que a pessoa viu. Os que chegaram depois continuam como novos.
    until: UUID


class MessageOutput(Output):
    """Um e-mail para o cliente."""

    event: Event
    status: Outcome
    created_at: dt.datetime
    sent_at: dt.datetime | None


class MessagesOutput(Output):
    items: list[MessageOutput]
    # O que o cliente ainda receberia por e-mail. Vazio quando é a equipe que precisa avisar.
    sends: list[Event]
    # Para onde eles vão. Nulo também para quem não pode ver os dados do cliente.
    address: str | None
    # O último foi recusado. A equipe precisa avisar por outro meio.
    refused: bool
