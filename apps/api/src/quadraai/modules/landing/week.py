"""Agrupa os dias da semana que têm o mesmo horário ou o mesmo preço. Regras puras."""

from collections.abc import Iterable, Mapping
from typing import NamedTuple

# A semana começa na segunda, como as pessoas leem. 0 é domingo.
_DAYS = (1, 2, 3, 4, 5, 6, 0)


class Band(NamedTuple):
    """Trecho com um só preço por hora. Minutos acima de 1440 são da madrugada seguinte."""

    start_minute: int
    end_minute: int
    price_cents: int


def group_days[T](week: Mapping[int, T]) -> list[tuple[tuple[int, ...], T]]:
    """[((1, 2, 3, 4), valor), ((5, 6, 0), outro)], na ordem do primeiro dia de cada grupo."""
    groups: list[tuple[list[int], T]] = []
    for day in _DAYS:
        if day not in week:
            continue
        same = next((days for days, value in groups if value == week[day]), None)
        if same is None:
            groups.append(([day], week[day]))
        else:
            same.append(day)
    return [(tuple(days), value) for days, value in groups]


def bands(segments: Iterable[Band]) -> tuple[Band, ...]:
    """Junta trechos seguidos de mesmo preço e descarta os que ainda estão sem preço."""
    found: list[Band] = []
    for item in segments:
        if not item.price_cents:
            continue
        last = found[-1] if found else None
        if last and (last.end_minute, last.price_cents) == (item.start_minute, item.price_cents):
            found[-1] = last._replace(end_minute=item.end_minute)
        else:
            found.append(item)
    return tuple(found)
