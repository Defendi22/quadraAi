"""O endereço da reserva e a mensagem pronta de WhatsApp (PLAN.md, seção 12.7).

Quem envia é uma pessoa da equipe, que pode mudar o texto antes.
"""

import re

from quadraai.core import security, wording
from quadraai.core.scope import Scope
from quadraai.modules.domains import service as domains
from quadraai.modules.reservations.models import Reservation
from quadraai.modules.reservations.service import ReservationView
from quadraai.modules.reservations.states import Status
from quadraai.modules.scheduling import service as scheduling
from quadraai.modules.settings import validators

_TEXTS: dict[Status, str] = {
    "pending_approval": "Recebemos o seu pedido de reserva.",
    "awaiting_payment": "A sua reserva espera o pagamento.",
    "confirmed": "A sua reserva está confirmada.",
    "completed": "Obrigado por jogar com a gente.",
    "no_show": "Sentimos a sua falta no jogo.",
    "rejected": "Não conseguimos atender o seu pedido de reserva.",
    "expired": "O seu pedido de reserva venceu sem resposta.",
    "cancelled": "A sua reserva foi cancelada.",
}
# Depois disso, o link não serve para mais nada.
_WITH_LINK: frozenset[Status] = frozenset({"pending_approval", "awaiting_payment", "confirmed"})


def link(scope: Scope, reservation: Reservation) -> str | None:
    """O endereço que abre a reserva sem login, no domínio da arena."""
    if reservation.access_token_encrypted is None:
        return None
    home = domains.primary_url(scope.db, scope.tenant_id)
    return home and f"{home}/reserva?c={security.decrypt(reservation.access_token_encrypted)}"


def whatsapp_url(
    scope: Scope, arena_name: str, view: ReservationView, *, with_link: bool
) -> str | None:
    """with_link: o link cancela a reserva, então só vai para quem já pode fazer isso."""
    row, court_name, _, customer = view
    # Telefone fixo do Brasil quase nunca tem WhatsApp, e o link abriria um erro.
    if not customer.phone or re.fullmatch(r"\+55\d{2}[2-5]\d{7}", customer.phone):
        return None
    timezone = scheduling.get_timezone(scope)
    starts_at, ends_at = (at.astimezone(timezone) for at in (row.starts_at, row.ends_at))
    status: Status = row.status  # type: ignore[assignment]
    text = (
        f"Olá, {customer.name.split()[0]}! Aqui é da {arena_name}. {_TEXTS[status]}\n"
        f"{wording.long_day(starts_at.date()).capitalize()}, "
        f"{wording.hours(starts_at, ends_at)}, {court_name}."
    )
    if with_link and status in _WITH_LINK and (url := link(scope, row)):
        text += f"\nVeja os detalhes: {url}"
    return validators.whatsapp_url(customer.phone, text)
