"""Horário de funcionamento: regras puras, sem banco (PLAN.md, seção 9.7).

Os minutos contam a partir da meia-noite local do dia da faixa. 1500 é 01:00 do dia seguinte.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import pairwise
from typing import Literal

DAY = 1440


@dataclass(frozen=True, order=True)
class Range:
    open_minute: int
    close_minute: int


# 0 é domingo, como no JavaScript e no PostgreSQL.
type Week = Mapping[int, tuple[Range, ...]]
Source = Literal["court_date", "arena_date", "court_week", "arena_week"]


@dataclass(frozen=True)
class Special:
    """Uma data especial. Sem faixas, o dia fica fechado."""

    ranges: tuple[Range, ...]


@dataclass(frozen=True)
class Calendar:
    """Tudo que define quando uma quadra abre."""

    arena_week: Week
    # None: a quadra herda a semana da arena. Vazio: ela tem semana própria e não abre.
    court_week: Week | None
    arena_dates: Mapping[date, Special]
    court_dates: Mapping[date, Special]


@dataclass(frozen=True)
class DaySchedule:
    source: Source
    ranges: tuple[Range, ...]


def weekday_of(day: date) -> int:
    return day.isoweekday() % 7


def day_schedule(calendar: Calendar, day: date) -> DaySchedule:
    """As faixas que começam neste dia. O nível mais específico vence por inteiro."""
    if special := calendar.court_dates.get(day):
        return DaySchedule("court_date", special.ranges)
    if special := calendar.arena_dates.get(day):
        return DaySchedule("arena_date", special.ranges)
    if calendar.court_week is not None:
        return DaySchedule("court_week", calendar.court_week.get(weekday_of(day), ()))
    return DaySchedule("arena_week", calendar.arena_week.get(weekday_of(day), ()))


def open_ranges(calendar: Calendar, day: date) -> list[Range]:
    """Tudo que está aberto a partir da meia-noite deste dia, já unido.

    Inclui a sobra da faixa de ontem que passou da meia-noite.
    """
    late = (
        Range(max(r.open_minute - DAY, 0), r.close_minute - DAY)
        for r in day_schedule(calendar, day - timedelta(days=1)).ranges
        if r.close_minute > DAY
    )
    merged: list[Range] = []
    for item in sorted([*late, *day_schedule(calendar, day).ranges]):
        if merged and item.open_minute <= merged[-1].close_minute:
            close = max(merged[-1].close_minute, item.close_minute)
            merged[-1] = Range(merged[-1].open_minute, close)
        else:
            merged.append(item)
    return merged


def overlapping_weekday(week: Week) -> int | None:
    """Primeiro dia com faixas sobrepostas, contando a sobra do dia anterior."""
    for weekday in range(7):
        today = sorted(week.get(weekday, ()))
        if has_overlap(today):
            return weekday
        # O dia anterior ao domingo é o sábado.
        spill = max((r.close_minute - DAY for r in week.get((weekday - 1) % 7, ())), default=0)
        if today and today[0].open_minute < spill:
            return weekday
    return None


def has_overlap(ranges: Iterable[Range]) -> bool:
    ordered = sorted(ranges)
    return any(b.open_minute < a.close_minute for a, b in pairwise(ordered))


# Feriados ---------------------------------------------------------------------------------

_FIXED = (
    (1, 1, "Confraternização Universal"),
    (4, 21, "Tiradentes"),
    (5, 1, "Dia do Trabalho"),
    (9, 7, "Independência do Brasil"),
    (10, 12, "Nossa Senhora Aparecida"),
    (11, 2, "Finados"),
    (11, 15, "Proclamação da República"),
    (11, 20, "Consciência Negra"),
    (12, 25, "Natal"),
)


@dataclass(frozen=True, order=True)
class Holiday:
    date: date
    name: str
    # Ponto facultativo: muita arena abre, então é só uma sugestão.
    is_optional: bool = False


def easter(year: int) -> date:
    """Algoritmo gregoriano anônimo."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = divmod(b, 4)
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    m = (32 + 2 * e + 2 * i - h - k) % 7
    n = (a + 11 * h + 22 * m) // 451
    month, day = divmod(h + m - 7 * n + 114, 31)
    return date(year, month, day + 1)


def national_holidays(year: int) -> list[Holiday]:
    sunday = easter(year)
    return sorted(
        [
            *(Holiday(date(year, month, day), name) for month, day, name in _FIXED),
            Holiday(sunday - timedelta(days=48), "Carnaval (segunda-feira)", is_optional=True),
            Holiday(sunday - timedelta(days=47), "Carnaval (terça-feira)", is_optional=True),
            Holiday(sunday - timedelta(days=2), "Sexta-feira Santa"),
            Holiday(sunday + timedelta(days=60), "Corpus Christi", is_optional=True),
        ]
    )
