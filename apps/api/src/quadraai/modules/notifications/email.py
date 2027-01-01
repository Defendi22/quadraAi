"""E-mails transacionais. Enviados só pelo worker, fora de transações."""

import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid, parseaddr
from html import escape

from quadraai.core import metrics
from quadraai.core.config import get_settings


@dataclass(frozen=True)
class Brand:
    """Quem assina. As cores são as que a arena escolheu para a página."""

    name: str = "QuadraAI"
    color: str = "#14532d"
    text_color: str = "#ffffff"


@dataclass(frozen=True)
class Message:
    subject: str
    title: str
    body: tuple[str, ...]
    facts: tuple[tuple[str, str], ...] = ()
    action: tuple[str, str] | None = None
    # Recado da arena.
    quote: str | None = None
    note: str = ""


def _layout(message: Message, brand: Brand) -> tuple[str, str]:
    """O mesmo conteúdo em texto e em HTML. Tudo que vem de fora é escapado."""
    quote = f"Recado de {brand.name}: {message.quote}" if message.quote else ""
    action = f"{message.action[0]}: {message.action[1]}" if message.action else ""
    facts = "\n".join(f"{label}: {value}" for label, value in message.facts)
    parts = (message.title, *message.body, facts, quote, action, message.note)
    plain = "\n\n".join(part for part in parts if part) + "\n"

    def paragraph(text: str, style: str) -> str:
        return f'<p style="margin:0 0 16px;line-height:1.5;{style}">{escape(text)}</p>\n'

    rows = "".join(
        f'<tr><td style="padding:6px 16px 6px 0;color:#55605a;vertical-align:top">{escape(label)}'
        f'</td><td style="padding:6px 0;font-weight:bold">{escape(value)}</td></tr>\n'
        for label, value in message.facts
    )
    table = (
        '<table role="presentation" style="margin:0 0 24px;border-collapse:collapse;'
        f'font-size:15px;line-height:1.4">\n{rows}</table>\n'
        if rows
        else ""
    )
    button = (
        f'<p style="margin:8px 0 {"24px" if message.note else "0"}">'
        f'<a href="{escape(message.action[1])}" style="'
        f"display:inline-block;background:{escape(brand.color)};color:{escape(brand.text_color)};"
        "padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold"
        f'">{escape(message.action[0])}</a></p>\n'
        if message.action
        else ""
    )
    html = (
        '<!doctype html><html lang="pt-BR"><body style="margin:0;padding:32px 16px;'
        'background:#f4f5f3;font-family:Arial,sans-serif;color:#17201b">\n'
        '<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:8px;'
        'padding:32px">\n'
        f'<p style="margin:0 0 24px;font-weight:bold">{escape(brand.name)}</p>\n'
        f'<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">{escape(message.title)}</h1>\n'
        + "".join(paragraph(text, "") for text in message.body)
        + table
        + (paragraph(quote, "padding:12px 16px;background:#f4f5f3") if quote else "")
        + button
        + (paragraph(message.note, "margin:0;font-size:13px;color:#55605a") if message.note else "")
        + "</div></body></html>"
    )
    return plain, html


class SendError(Exception):
    """O envio falhou. Não leva o endereço, porque a mensagem vai para os registros."""

    def __init__(self, cause: str, *, refused: bool = False) -> None:
        super().__init__(cause)
        # O servidor disse que este endereço não recebe. Tentar de novo não adianta.
        self.refused = refused


def one_line(value: str) -> str:
    """Nome que vai em um cabeçalho: uma quebra de linha ali seria recusada no envio."""
    return " ".join(value.split())


def send(
    to: str,
    message: Message,
    *,
    brand: Brand | None = None,
    reply_to: str | None = None,
    message_id: str | None = None,
) -> None:
    settings = get_settings()
    _, address = parseaddr(settings.mail_from)
    domain = address.rpartition("@")[2]
    mail = EmailMessage()
    mail["From"] = formataddr((one_line(brand.name), address)) if brand else settings.mail_from
    mail["To"] = to
    if reply_to:
        mail["Reply-To"] = reply_to
    mail["Subject"] = one_line(message.subject)
    mail["Date"] = formatdate()
    # Com identificador fixo, um envio repetido é reconhecido por muitos provedores.
    mail["Message-ID"] = f"<{message_id}@{domain}>" if message_id else make_msgid(domain=domain)
    # Evita a resposta automática de férias.
    mail["Auto-Submitted"] = "auto-generated"
    plain, html = _layout(message, brand or Brand())
    mail.set_content(plain)
    mail.add_alternative(html, subtype="html")
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
            if settings.smtp_starttls:
                # Sem o contexto, o Python não confere de quem é o certificado.
                smtp.starttls(context=ssl.create_default_context())
            if settings.smtp_user and settings.smtp_password:
                smtp.login(settings.smtp_user, settings.smtp_password.get_secret_value())
            smtp.send_message(mail)
    except smtplib.SMTPRecipientsRefused as error:
        codes = [code for code, _ in error.recipients.values()]
        refused = all(code >= 500 for code in codes)
        metrics.EMAILS.labels("refused" if refused else "failed").inc()
        raise SendError(f"recipient_refused {codes}", refused=refused) from None
    except (smtplib.SMTPException, OSError) as error:
        metrics.EMAILS.labels("failed").inc()
        code = getattr(error, "smtp_code", None) or getattr(error, "errno", None)
        raise SendError(f"{type(error).__name__} {code or ''}".strip()) from None
    metrics.EMAILS.labels("sent").inc()


# O token vai no fragmento da URL, que o navegador não envia ao servidor.
def send_invitation(to: str, tenant_name: str, token: str) -> None:
    settings = get_settings()
    send(
        to,
        Message(
            subject=f"Convite para acessar {tenant_name}",
            title=f"Você foi convidado para a equipe de {tenant_name}",
            body=("Aceite o convite para acessar o painel da arena no QuadraAI.",),
            action=("Aceitar convite", f"{settings.dashboard_url}/convite#token={token}"),
            note=f"O convite vale por {settings.invitation_days} dias. "
            "Se você não esperava este e-mail, pode ignorá-lo.",
        ),
    )


def send_password_reset(to: str, token: str) -> None:
    settings = get_settings()
    send(
        to,
        Message(
            subject="Crie uma nova senha",
            title="Crie uma nova senha",
            body=("Recebemos um pedido para trocar a senha da sua conta no QuadraAI.",),
            action=("Criar nova senha", f"{settings.dashboard_url}/nova-senha#token={token}"),
            note=f"O link vale por {settings.password_reset_minutes} minutos. "
            "Se não foi você, ignore este e-mail. Sua senha continua a mesma.",
        ),
    )


def send_owner_invited(to: str, tenant_name: str, invited: str) -> None:
    send(
        to,
        Message(
            subject=f"Novo proprietário convidado em {tenant_name}",
            title="Um novo proprietário foi convidado",
            body=(
                f"A equipe do QuadraAI convidou {invited} para ser proprietário de {tenant_name}.",
                "Quem aceitar o convite terá acesso a todos os dados da arena.",
            ),
            action=("Ver a equipe", get_settings().dashboard_url),
            note="Se você não pediu isso, cancele o convite na tela de equipe e fale com a gente.",
        ),
    )


def send_totp_failures(to: str) -> None:
    send(
        to,
        Message(
            subject="Tentativas de entrar na sua conta",
            title="Alguém errou o código da sua conta",
            body=(
                "Houve três tentativas de entrar no console com a sua senha e um código errado.",
                "Se não foi você, alguém sabe a sua senha. Troque-a agora.",
            ),
            action=("Trocar a senha", f"{get_settings().dashboard_url}/esqueci-a-senha"),
        ),
    )
