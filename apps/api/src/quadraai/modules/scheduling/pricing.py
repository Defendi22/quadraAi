"""Cálculo do preço: função pura (PLAN.md, seção 11.6)."""

from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from itertools import pairwise
from uuid import UUID
from zoneinfo import ZoneInfo

from quadraai.modules.scheduling.hours import Range, weekday_of


@dataclass(frozen=True)
class PriceRule:
    id: UUID
    name: str
    price_cents: int
    weekdays: frozenset[int]
    start_minute: int
    # Acima de 1440 a regra segue pela madrugada e continua sendo do dia em que começou.
    end_minute: int
    court_id: UUID | None = None
    modality_id: UUID | None = None
    valid_from: date | None = None
    valid_until: date | None = None
    priority: int = 0

    def applies_to(self, court_id: UUID, modality_id: UUID | None) -> bool:
        return self.court_id in (None, court_id) and self.modality_id in (None, modality_id)

    def starts_on(self, day: date) -> bool:
        return (
            weekday_of(day) in self.weekdays
            and (self.valid_from is None or day >= self.valid_from)
            and (self.valid_until is None or day <= self.valid_until)
        )

    @property
    def rank(self) -> tuple[int, bool, bool, UUID]:
        # Prioridade, depois quadra, depois modalidade e, por fim, a mais recente (UUIDv7).
        return (self.priority, self.court_id is not None, self.modality_id is not None, self.id)


@dataclass(frozen=True)
class PriceLine:
    """Trecho com um só preço por hora. rule_id nulo é o preço base da quadra."""

    rule_id: UUID | None
    name: str
    starts_at: datetime
    ends_at: datetime
    minutes: int
    price_cents: int


@dataclass(frozen=True)
class Price:
    total_cents: int
    lines: tuple[PriceLine, ...]


def local_instant(day: date, minute: int, timezone: ZoneInfo) -> datetime:
    """Instante de um horário de relógio. A base de fusos resolve o horário de verão."""
    extra, rest = divmod(minute, 1440)
    clock = time(rest // 60, rest % 60)
    return datetime.combine(day + timedelta(days=extra), clock, timezone).astimezone(UTC)


def _windows(
    rules: Iterable[PriceRule], first: date, last: date, timezone: ZoneInfo
) -> Iterator[tuple[datetime, datetime, PriceRule]]:
    for rule in rules:
        # Começa na véspera, por causa das faixas que passam da meia-noite.
        for offset in range(-1, (last - first).days + 1):
            day = first + timedelta(days=offset)
            if rule.starts_on(day):
                start = local_instant(day, rule.start_minute, timezone)
                end = local_instant(day, rule.end_minute, timezone)
                yield start, end, rule


def calculate(
    *,
    starts_at: datetime,
    ends_at: datetime,
    timezone: ZoneInfo,
    base_price_cents: int,
    rules: Iterable[PriceRule],
    court_id: UUID,
    modality_id: UUID | None,
) -> Price:
    """Divide a reserva nos limites das regras. Só o total é arredondado para centavos."""
    start, end = starts_at.astimezone(UTC), ends_at.astimezone(UTC)
    if end <= start:
        raise ValueError("O fim precisa ser depois do início.")
    windows = list(
        _windows(
            [rule for rule in rules if rule.applies_to(court_id, modality_id)],
            start.astimezone(timezone).date(),
            end.astimezone(timezone).date(),
            timezone,
        )
    )
    limits = {start, end} | {t for a, b, _ in windows for t in (a, b) if start < t < end}
    points = sorted(limits)

    lines: list[PriceLine] = []
    cent_minutes = 0  # Centavos vezes minutos: soma exata, sem frações.
    for left, right in pairwise(points):
        best = max(
            (rule for a, b, rule in windows if a <= left and right <= b),
            key=lambda rule: rule.rank,
            default=None,
        )
        cents = best.price_cents if best else base_price_cents
        minutes = int((right - left).total_seconds()) // 60
        cent_minutes += cents * minutes
        rule_id = best.id if best else None
        if lines and lines[-1].rule_id == rule_id:
            previous = lines.pop()
            left, minutes = previous.starts_at, previous.minutes + minutes
        name = best.name if best else "Preço base"
        lines.append(PriceLine(rule_id, name, left, right, minutes, cents))
    # Meio centavo arredonda para cima.
    return Price((cent_minutes + 30) // 60, tuple(lines))


@dataclass(frozen=True)
class Segment:
    """Trecho de um dia, em minutos desde a meia-noite local. Acima de 1440 é a madrugada."""

    rule_id: UUID | None
    name: str
    start_minute: int
    end_minute: int
    price_cents: int


def segments(
    day: date,
    opening: Range,
    *,
    timezone: ZoneInfo,
    base_price_cents: int,
    rules: Iterable[PriceRule],
    court_id: UUID,
    modality_id: UUID | None,
) -> list[Segment]:
    """Divide uma faixa aberta pelo mesmo cálculo da reserva."""
    price = calculate(
        starts_at=local_instant(day, opening.open_minute, timezone),
        ends_at=local_instant(day, opening.close_minute, timezone),
        timezone=timezone,
        base_price_cents=base_price_cents,
        rules=rules,
        court_id=court_id,
        modality_id=modality_id,
    )

    def minute(moment: datetime) -> int:
        local = moment.astimezone(timezone)
        return (local.date() - day).days * 1440 + local.hour * 60 + local.minute

    return [
        Segment(line.rule_id, line.name, minute(line.starts_at), minute(line.ends_at),
                line.price_cents)
        for line in price.lines
    ]  # fmt: skip
