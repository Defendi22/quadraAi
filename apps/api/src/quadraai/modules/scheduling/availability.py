"""Quando dá para jogar: regras puras, sem banco (PLAN.md, seção 11.4)."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from quadraai.modules.scheduling.hours import Calendar, day_schedule
from quadraai.modules.scheduling.pricing import local_instant


@dataclass(frozen=True, order=True)
class Period:
    """Fechado no início e aberto no fim: 18h às 19h e 19h às 20h não se tocam."""

    starts_at: datetime
    ends_at: datetime

    def overlaps(self, other: Period) -> bool:
        return self.starts_at < other.ends_at and other.starts_at < self.ends_at

    def contains(self, other: Period) -> bool:
        return self.starts_at <= other.starts_at and other.ends_at <= self.ends_at


@dataclass(frozen=True)
class Problem:
    """Por que o horário pedido não serve, com o campo que resolve."""

    field: str
    message: str


def days_between(first: date, last: date) -> list[date]:
    return [first + timedelta(days=offset) for offset in range((last - first).days + 1)]


def open_periods(calendar: Calendar, first: date, last: date, timezone: ZoneInfo) -> list[Period]:
    """Tudo que está aberto nestes dias, já unido.

    Começa na véspera, pela faixa que passa da meia-noite, e vai até o dia seguinte, para uma
    arena 24 horas aceitar um jogo que atravessa a virada.
    """
    found = sorted(
        Period(
            local_instant(day, item.open_minute, timezone),
            local_instant(day, item.close_minute, timezone),
        )
        for day in days_between(first - timedelta(days=1), last + timedelta(days=1))
        for item in day_schedule(calendar, day).ranges
    )
    merged: list[Period] = []
    for item in found:
        if merged and item.starts_at <= merged[-1].ends_at:
            merged[-1] = Period(merged[-1].starts_at, max(merged[-1].ends_at, item.ends_at))
        else:
            merged.append(item)
    return merged


def offered_starts(
    calendar: Calendar, day: date, step_minutes: int, timezone: ZoneInfo
) -> list[datetime]:
    """Os inícios deste dia do calendário, contados a partir da abertura de cada faixa."""
    found = {
        local_instant(owner, minute, timezone)
        for owner in (day - timedelta(days=1), day)
        for item in day_schedule(calendar, owner).ranges
        for minute in range(item.open_minute, item.close_minute, step_minutes)
    }
    return sorted(start for start in found if start.astimezone(timezone).date() == day)


def durations(rules: Mapping[str, Any]) -> list[int]:
    shortest, longest = rules["min_duration_minutes"], rules["max_duration_minutes"]
    return list(range(shortest, longest + 1, rules["duration_step_minutes"]))


def occupied(period: Period, buffer_minutes: int) -> Period:
    """O que a quadra fica indisponível: o jogo e o preparo depois dele."""
    return Period(period.starts_at, period.ends_at + timedelta(minutes=buffer_minutes))


def staff_problem(
    period: Period, rules: Mapping[str, Any], opened: Sequence[Period]
) -> Problem | None:
    """O que vale também para a equipe: duração e horário de funcionamento."""
    minutes = int((period.ends_at - period.starts_at).total_seconds()) // 60
    allowed = durations(rules)
    if minutes not in allowed:
        return Problem("duration_minutes", f"Nesta quadra, a duração é de {_as_text(allowed)}.")
    if not any(item.contains(period) for item in opened):
        return Problem("starts_at", "A quadra não está aberta em todo este horário.")
    return None


def online_problem(
    starts_at: datetime,
    calendar: Calendar,
    rules: Mapping[str, Any],
    now: datetime,
    timezone: ZoneInfo,
) -> Problem | None:
    """O que só vale para quem reserva pela página: os inícios oferecidos e a antecedência."""
    if starts_at < now + timedelta(minutes=rules["min_advance_minutes"]):
        return Problem("starts_at", "Este horário está muito próximo. Fale com a arena.")
    last = now.astimezone(timezone).date() + timedelta(days=rules["max_advance_days"])
    if starts_at.astimezone(timezone).date() > last:
        return Problem("starts_at", "As reservas ainda não abriram para esta data.")
    day = starts_at.astimezone(timezone).date()
    if starts_at not in offered_starts(calendar, day, rules["start_step_minutes"], timezone):
        return Problem("starts_at", "Escolha um dos horários oferecidos.")
    return None


def free_periods(
    calendar: Calendar,
    day: date,
    *,
    duration_minutes: int,
    rules: Mapping[str, Any],
    busy: Iterable[Period],
    now: datetime,
    timezone: ZoneInfo,
    online: bool,
) -> list[Period]:
    """Os horários livres de uma quadra neste dia."""
    if duration_minutes not in durations(rules):
        return []
    opened = open_periods(calendar, day, day, timezone)
    taken = list(busy)
    found = []
    for start in offered_starts(calendar, day, rules["start_step_minutes"], timezone):
        period = Period(start, start + timedelta(minutes=duration_minutes))
        if start < now or not any(item.contains(period) for item in opened):
            continue
        if online and online_problem(start, calendar, rules, now, timezone):
            continue
        whole = occupied(period, rules["buffer_minutes"])
        if not any(whole.overlaps(item) for item in taken):
            found.append(period)
    return found


def day_limits(first: date, last: date, timezone: ZoneInfo) -> Period:
    """Da meia-noite do primeiro dia à meia-noite depois do último, no relógio da arena."""
    return Period(
        local_instant(first, 0, timezone), local_instant(last + timedelta(days=1), 0, timezone)
    )


def _minutes(periods: Iterable[Period], window: Period) -> float:
    return (
        sum(
            (
                min(item.ends_at, window.ends_at) - max(item.starts_at, window.starts_at)
            ).total_seconds()
            for item in periods
            if item.overlaps(window)
        )
        / 60
    )


@dataclass(frozen=True)
class CourtDay:
    """O que uma quadra tem em um período. Em cada lista, nada se sobrepõe."""

    opened: Sequence[Period]
    blocked: Sequence[Period]
    taken: Sequence[Period]


def occupancy(courts: Iterable[CourtDay], window: Period) -> int | None:
    """Quanto do tempo que dava para vender está com jogo, em porcentagem. Nulo se nada abriu.

    O bloqueio sai da conta, porque aquele tempo não estava à venda. Jogo fora do horário de
    funcionamento também, ou a conta passaria de 100%.
    """
    for_sale = used = 0.0
    for court in courts:
        for item in court.opened:
            if item.overlaps(window):
                part = Period(
                    max(item.starts_at, window.starts_at), min(item.ends_at, window.ends_at)
                )
                for_sale += _minutes([part], window) - _minutes(court.blocked, part)
                used += _minutes(court.taken, part)
    if for_sale <= 0:
        return None
    percent = round(100 * used / for_sale)
    # 0% e 100% só quando é exatamente isso.
    return min(max(percent, int(used > 0)), 99 if used < for_sale else 100)


def _as_text(minutes: Sequence[int]) -> str:
    def one(value: int) -> str:
        hours, rest = divmod(value, 60)
        return f"{hours}h{rest:02}" if hours and rest else f"{hours}h" if hours else f"{rest} min"

    first = one(minutes[0])
    if len(minutes) == 1:
        return first
    step = minutes[1] - minutes[0]
    return f"{first} a {one(minutes[-1])}, de {one(step)} em {one(step)}"


def to_utc(moment: datetime) -> datetime:
    """Sem segundos: a agenda trabalha em minutos inteiros."""
    return moment.astimezone(UTC).replace(second=0, microsecond=0)
