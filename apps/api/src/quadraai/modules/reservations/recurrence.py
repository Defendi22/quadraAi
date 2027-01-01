"""As datas de um horário fixo: regras puras, sem banco (PLAN.md, seção 11.8)."""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from quadraai.modules.scheduling.availability import Period
from quadraai.modules.scheduling.pricing import local_instant

WEEK = timedelta(days=7)
# Oito semanas à frente, contando hoje.
WINDOW_DAYS = 56
# O primeiro jogo pode ser marcado com esta antecedência.
MAX_START_DAYS = 90


def window_end(today: date) -> date:
    return today + timedelta(days=WINDOW_DAYS - 1)


def weekly(first: date, last: date, ends_on: date | None) -> list[date]:
    """De sete em sete dias a partir de first, sem passar de last nem do fim marcado."""
    limit = min(last, ends_on) if ends_on else last
    return [first + WEEK * n for n in range((limit - first).days // 7 + 1)]


def game(day: date, start_minute: int, duration_minutes: int, timezone: ZoneInfo) -> Period:
    """O mesmo horário de relógio toda semana, inclusive quando o horário de verão muda."""
    starts_at = local_instant(day, start_minute, timezone)
    return Period(starts_at, starts_at + timedelta(minutes=duration_minutes))


def is_over(ends_on: date | None, ended_at: datetime | None, today: date) -> bool:
    return ended_at is not None or (ends_on is not None and ends_on < today)
