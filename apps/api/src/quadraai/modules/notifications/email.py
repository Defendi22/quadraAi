"""E-mails transacionais. Enviados só pelo worker, fora de transações."""

import smtplib
from email.message import EmailMessage
from html import escape

from quadraai.core.config import get_settings


def _layout(title: str, body: str, action: str, url: str, note: str) -> tuple[str, str]:
    plain = f"{title}\n\n{body}\n\n{action}: {url}\n\n{note}\n"
    html = f"""<!doctype html><html lang="pt-BR"><body style="margin:0;padding:32px 16px;\
background:#f4f5f3;font-family:Arial,sans-serif;color:#17201b">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:8px;padding:32px">
<p style="margin:0 0 24px;font-weight:bold">QuadraAI</p>
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">{escape(title)}</h1>
<p style="margin:0 0 24px;line-height:1.5">{escape(body)}</p>
<a href="{escape(url)}" style="display:inline-block;background:#14532d;color:#fff;\
padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold">{escape(action)}</a>
<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#55605a">{escape(note)}</p>
</div></body></html>"""
    return plain, html


def _send(to: str, subject: str, content: tuple[str, str]) -> None:
    settings = get_settings()
    message = EmailMessage()
    message["From"] = settings.mail_from
    message["To"] = to
    message["Subject"] = subject
    message.set_content(content[0])
    message.add_alternative(content[1], subtype="html")
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
        if settings.smtp_starttls:
            smtp.starttls()
        if settings.smtp_user and settings.smtp_password:
            smtp.login(settings.smtp_user, settings.smtp_password.get_secret_value())
        smtp.send_message(message)


# O token vai no fragmento da URL, que o navegador não envia ao servidor.
def send_invitation(to: str, tenant_name: str, token: str) -> None:
    settings = get_settings()
    _send(
        to,
        f"Convite para acessar {tenant_name}",
        _layout(
            f"Você foi convidado para a equipe de {tenant_name}",
            "Aceite o convite para acessar o painel da arena no QuadraAI.",
            "Aceitar convite",
            f"{settings.dashboard_url}/convite#token={token}",
            f"O convite vale por {settings.invitation_days} dias. "
            "Se você não esperava este e-mail, pode ignorá-lo.",
        ),
    )


def send_password_reset(to: str, token: str) -> None:
    settings = get_settings()
    _send(
        to,
        "Crie uma nova senha",
        _layout(
            "Crie uma nova senha",
            "Recebemos um pedido para trocar a senha da sua conta no QuadraAI.",
            "Criar nova senha",
            f"{settings.dashboard_url}/nova-senha#token={token}",
            f"O link vale por {settings.password_reset_minutes} minutos. "
            "Se não foi você, ignore este e-mail. Sua senha continua a mesma.",
        ),
    )
