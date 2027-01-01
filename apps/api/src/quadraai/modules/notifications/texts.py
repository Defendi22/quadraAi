"""O texto de cada e-mail de reserva. Regras puras, sem banco.

O e-mail do cliente não cita nome: ele foi digitado por quem reservou, e um texto livre ali
deixaria qualquer um usar a arena para mandar recado a terceiros.
"""

from dataclasses import dataclass
from datetime import date, datetime

from quadraai.core import wording
from quadraai.modules.notifications.email import Message
from quadraai.modules.notifications.options import Event


@dataclass(frozen=True)
class Game:
    """Uma reserva, com os horários já no fuso da arena."""

    arena: str
    court: str
    modality: str
    code: str
    starts_at: datetime
    ends_at: datetime
    total_cents: int
    deposit_cents: int
    paid_cents: int
    # Até quando a arena responde a um pedido.
    answer_until: datetime | None
    waiting: bool
    cancelled_by_customer: bool
    # O link da pessoa. Nulo nas reservas feitas antes de ele existir.
    url: str | None


@dataclass(frozen=True)
class Weekly:
    """Um horário fixo."""

    arena: str
    court: str
    modality: str
    first: datetime
    ends: datetime
    # O próximo que vai mesmo acontecer. A primeira data pode ter sido pulada.
    next_game: datetime | None
    price_cents: int
    # As próximas datas sem jogo.
    skipped: tuple[date, ...]
    # O último dia, quando o fim é em uma data. Nulo com ended é "a partir de agora".
    last_day: date | None


@dataclass(frozen=True)
class Person:
    """Quem reservou, para o aviso da equipe."""

    name: str
    phone: str | None


def _when(game: Game) -> str:
    day = wording.long_day(game.starts_at.date())
    return f"{day}, {wording.hours(game.starts_at, game.ends_at)}"


def _short(game: Game) -> str:
    """Para o assunto: 01/01 às 18:00."""
    return f"{game.starts_at:%d/%m} às {game.starts_at:%H:%M}"


def _facts(game: Game) -> tuple[tuple[str, str], ...]:
    return (
        ("Quando", _when(game)),
        ("Quadra", f"{game.court}, {game.modality}"),
        ("Valor", wording.money(game.total_cents)),
        ("Código", game.code),
    )


_LINK_NOTE = "Quem tiver o link consegue ver e cancelar a reserva. Repasse só a quem vai jogar."


def _payment(game: Game) -> tuple[str, ...]:
    missing = game.total_cents - game.paid_cents
    if missing <= 0:
        return ()
    if game.deposit_cents > game.paid_cents:
        left = wording.money(game.deposit_cents - game.paid_cents)
        return (f"Para garantir o horário, pague o sinal de {left}. O link mostra como.",)
    return ()


def _refund(game: Game) -> tuple[str, ...]:
    if game.paid_cents <= 0:
        return ()
    return (
        f"A arena registrou {wording.money(game.paid_cents)} desta reserva. "
        "Responda este e-mail para combinar a devolução.",
    )


def for_customer(event: Event, game: Game, note: str | None) -> Message:
    at = _short(game)
    view = ("Ver reserva", game.url) if game.url else None
    facts = _facts(game)
    match event:
        case "requested":
            until = game.answer_until
            limit = f" até {until:%d/%m às %H:%M}" if until else ""
            return Message(
                subject=f"Pedido enviado para {game.arena}: {at}",
                title="Pedido enviado",
                body=(f"{game.arena} responde{limit}. O horário está guardado para você.",),
                facts=facts,
                action=("Ver pedido", game.url) if game.url else None,
                note=_LINK_NOTE if game.url else "",
            )
        case "confirmed":
            return Message(
                subject=f"Reserva confirmada em {game.arena}: {at}",
                title="Reserva confirmada",
                body=_payment(game) if game.url else (),
                facts=facts,
                action=view,
                quote=note,
                note=_LINK_NOTE if game.url else "",
            )
        case "rejected":
            return Message(
                subject=f"Pedido recusado em {game.arena}: {at}",
                title="Pedido recusado",
                body=(f"{game.arena} não pôde atender este horário.", *_refund(game)),
                facts=facts,
                note="Responda este e-mail para falar com a arena.",
            )
        case "expired":
            return Message(
                subject=f"Pedido sem resposta em {game.arena}: {at}",
                title="O pedido venceu",
                body=(
                    f"{game.arena} não respondeu a tempo, e o horário foi liberado.",
                    *_refund(game),
                ),
                facts=facts,
                note="Responda este e-mail para falar com a arena.",
            )
        case "cancelled":
            text = (
                "Você cancelou esta reserva."
                if game.cancelled_by_customer
                else f"{game.arena} cancelou esta reserva."
            )
            return Message(
                subject=f"Reserva cancelada em {game.arena}: {at}",
                title="Reserva cancelada",
                body=(text, *_refund(game)),
                facts=facts,
                note="Responda este e-mail para falar com a arena.",
            )
        case "rescheduled":
            return Message(
                subject=f"Novo horário em {game.arena}: {at}",
                title="Seu pedido mudou de horário" if game.waiting else "Sua reserva mudou",
                body=("Estes são os dados novos. O horário anterior deixou de valer.",),
                facts=facts,
                action=view,
                note=_LINK_NOTE if game.url else "",
            )
        case "reminder":
            return Message(
                subject=f"Lembrete: seu jogo em {game.arena}, {at}",
                title="Seu jogo está chegando",
                body=("Se não puder ir, avise antes para liberar o horário.",),
                facts=facts,
                action=view,
                quote=note,
            )
        case _:
            raise ValueError(event)


def _weekly_facts(weekly: Weekly) -> tuple[tuple[str, str], ...]:
    day = wording.weekday(weekly.first.date())
    return (
        ("Quando", f"Toda semana, {day}, {wording.hours(weekly.first, weekly.ends)}"),
        ("Quadra", f"{weekly.court}, {weekly.modality}"),
        ("Valor por jogo", wording.money(weekly.price_cents)),
    )


def weekly_for_customer(event: Event, weekly: Weekly) -> Message:
    note = "Responda este e-mail para falar com a arena."
    if event == "recurring_started":
        first = wording.long_day((weekly.next_game or weekly.first).date())
        skipped = ", ".join(f"{day:%d/%m}" for day in weekly.skipped)
        return Message(
            subject=f"Horário fixo marcado em {weekly.arena}",
            title="Seu horário fixo está marcado",
            body=(
                f"O primeiro jogo é {first}.",
                *((f"Não vai ter jogo em: {skipped}.",) if skipped else ()),
            ),
            facts=_weekly_facts(weekly),
            note=note,
        )
    last = weekly.last_day
    return Message(
        subject=f"Horário fixo encerrado em {weekly.arena}",
        title="Seu horário fixo vai terminar" if last else "Seu horário fixo foi encerrado",
        body=(
            f"Ele vale até {wording.long_day(last)}. Os jogos depois dessa data foram cancelados."
            if last
            else "Os próximos jogos foram cancelados.",
        ),
        facts=_weekly_facts(weekly),
        note=note,
    )


def _who(person: Person) -> tuple[tuple[str, str], ...]:
    return (("Cliente", person.name), *((("Celular", person.phone),) if person.phone else ()))


def for_staff(event: Event, game: Game, person: Person, url: str) -> Message:
    at = _short(game)
    facts = (*_who(person), *_facts(game))
    if event == "requested":
        until = game.answer_until
        limit = f" até {until:%d/%m às %H:%M}" if until else ""
        return Message(
            subject=f"Pedido de reserva: {game.court}, {at}",
            title="Novo pedido de reserva",
            body=(f"Responda{limit}. Depois disso, o horário é liberado.",),
            facts=facts,
            action=("Responder no painel", url),
        )
    if event == "confirmed":
        return Message(
            subject=f"Nova reserva: {game.court}, {at}",
            title="Nova reserva pela página",
            body=(),
            facts=facts,
            action=("Abrir no painel", url),
        )
    return Message(
        subject=f"Reserva cancelada: {game.court}, {at}",
        title="O cliente cancelou a reserva",
        body=(
            "O horário voltou a ficar livre.",
            *(
                (f"Há {wording.money(game.paid_cents)} registrados nela. Confira a devolução.",)
                if game.paid_cents > 0
                else ()
            ),
        ),
        facts=facts,
        action=("Abrir no painel", url),
    )


def weekly_for_staff(weekly: Weekly, person: Person, url: str) -> Message:
    days = ", ".join(f"{day:%d/%m}" for day in weekly.skipped)
    return Message(
        subject=f"Horário fixo sem jogo: {weekly.court}, {days}",
        title="Um horário fixo ficou sem jogo",
        body=(f"Não deu para marcar: {days}. Combine com o cliente.",),
        facts=(*_who(person), *_weekly_facts(weekly)),
        action=("Ver horários fixos", url),
    )
