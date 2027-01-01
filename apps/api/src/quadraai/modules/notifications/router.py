from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from quadraai.modules.identity.dependencies import TenantContext, require
from quadraai.modules.notifications import service
from quadraai.modules.notifications.options import Key
from quadraai.modules.notifications.schemas import (
    MessagesOutput,
    NotificationOutput,
    NotificationPage,
    NotificationSettingsOutput,
    OptionOutput,
    ReadInput,
    UnreadOutput,
    UpdateOptionInput,
)
from quadraai.modules.settings import service as settings

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}", tags=["avisos"])

Reader = Annotated[TenantContext, Depends(require(service.READER))]
Manager = Annotated[TenantContext, Depends(require("settings.manage"))]


@router.get("/notifications")
def list_notifications(
    ctx: Reader,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> NotificationPage:
    """Os avisos desta pessoa, do mais novo para o mais antigo."""
    rows = service.list_inbox(ctx.scope, cursor=cursor, limit=limit)
    return NotificationPage(
        items=[
            NotificationOutput(
                id=row.id,
                event=row.event,
                created_at=row.created_at,
                read=row.read_at is not None,
                reservation_id=row.reservation_id,
                recurring_id=row.recurring_id,
                customer_name=customer_name,
                court_name=court_name,
                starts_at=starts_at,
            )
            for row, customer_name, court_name, starts_at in rows
        ],
        next_cursor=rows[-1][0].id if len(rows) == limit else None,
    )


@router.get("/notifications/unread")
def count_unread(ctx: Reader) -> UnreadOutput:
    """Quantos avisos novos esta pessoa tem."""
    return UnreadOutput(unread=service.unread(ctx.scope))


@router.post("/notifications/read")
def mark_notifications_read(body: ReadInput, ctx: Reader) -> UnreadOutput:
    """Marca como lidos os avisos até o informado. Os que chegaram depois continuam novos."""
    service.mark_read(ctx.scope, body.until)
    return UnreadOutput(unread=service.unread(ctx.scope))


@router.get("/reservations/{reservation_id}/messages")
def list_reservation_messages(reservation_id: UUID, ctx: Reader) -> MessagesOutput:
    """Os e-mails para o cliente sobre esta reserva, e se chegaram a sair."""
    return _messages(ctx, service.about_reservation(ctx.scope, reservation_id))


@router.get("/recurring/{recurring_id}/messages")
def list_recurring_messages(recurring_id: UUID, ctx: Reader) -> MessagesOutput:
    """Os e-mails para o cliente sobre este horário fixo. Os de cada jogo ficam na reserva."""
    return _messages(ctx, service.about_recurring(ctx.scope, recurring_id))


def _messages(ctx: TenantContext, found: service.Correspondence) -> MessagesOutput:
    output = MessagesOutput.model_validate(found)
    if "customers.read" not in ctx.membership.permissions:
        output.address = None
    return output


def _output(ctx: TenantContext) -> NotificationSettingsOutput:
    return NotificationSettingsOutput(
        blocker=service.blocker(ctx.scope),
        arena_email=settings.get_settings(ctx.scope)[1].email,
        options=[
            OptionOutput(
                key=choice.option.key,
                enabled=choice.enabled,
                locked=choice.option.locked,
                hours_before=choice.hours_before,
                accepts_note=choice.option.accepts_note,
                note=choice.note,
            )
            for choice in service.choices(ctx.scope).values()
        ],
    )


@router.get("/notification-settings")
def get_notification_settings(ctx: Manager) -> NotificationSettingsOutput:
    """Quais e-mails a arena envia, e o que impede o envio."""
    return _output(ctx)


@router.put("/notification-settings/{key}")
def update_notification_setting(
    key: Key, body: UpdateOptionInput, ctx: Manager
) -> NotificationSettingsOutput:
    """Liga ou desliga um e-mail. O lembrete tem antecedência, e alguns aceitam um recado."""
    service.update_option(ctx.scope, key, body)
    return _output(ctx)
