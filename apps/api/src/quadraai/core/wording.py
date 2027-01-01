"""Datas, horas e valores por extenso, para os textos que a API escreve."""

from datetime import date, datetime

WEEKDAYS = ("domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira",
            "sexta-feira", "sábado")  # fmt: skip
_MONTHS = ("janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto",
           "setembro", "outubro", "novembro", "dezembro")  # fmt: skip


def weekday(day: date) -> str:
    return WEEKDAYS[day.isoweekday() % 7]


def long_day(day: date) -> str:
    """Como sexta-feira, 1 de janeiro."""
    return f"{weekday(day)}, {day.day} de {_MONTHS[day.month - 1]}"


def hours(starts_at: datetime, ends_at: datetime) -> str:
    """Como das 18:00 às 19:30. Os dois já estão no fuso da arena."""
    return f"das {starts_at:%H:%M} às {ends_at:%H:%M}"


def money(cents: int) -> str:
    """Como R$ 1.350,00."""
    return "R$ " + f"{cents / 100:,.2f}".translate(str.maketrans(",.", ".,"))
