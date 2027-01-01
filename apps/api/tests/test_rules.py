"""Regras puras da configuração: não usam banco nem rede."""

import io
from collections.abc import Mapping
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid7
from zoneinfo import ZoneInfo

import pytest
from PIL import Image
from pydantic import ValidationError

from quadraai.modules.catalog import images
from quadraai.modules.finance.schemas import normalize_pix_key
from quadraai.modules.landing.content import CONTENT_TYPES, image_ids
from quadraai.modules.landing.week import Band, bands, group_days
from quadraai.modules.scheduling.hours import (
    Calendar,
    Range,
    Special,
    day_schedule,
    easter,
    national_holidays,
    open_ranges,
    overlapping_weekday,
)
from quadraai.modules.scheduling.pricing import Price, PriceRule, calculate
from quadraai.modules.scheduling.rules import DEFAULT_RULES, effective, problems
from quadraai.modules.settings import setup, validators
from quadraai.modules.settings.entitlements import ModuleFacts, Pending, evaluate

SAO_PAULO = ZoneInfo("America/Sao_Paulo")
FRIDAY, SATURDAY, SUNDAY = date(2027, 1, 8), date(2027, 1, 9), date(2027, 1, 10)

# Dados da arena ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("529.982.247-25", "52998224725"),
        ("11.222.333/0001-81", "11222333000181"),
        # Exemplo oficial do CNPJ com letras.
        ("12.abc.345/01de-35", "12ABC34501DE35"),
    ],
)
def test_document_is_normalized(typed: str, stored: str) -> None:
    assert validators.document(typed) == stored


@pytest.mark.parametrize(
    "typed", ["529.982.247-24", "111.111.111-11", "11.222.333/0001-80", "12ABC34501DE36", "abc", ""]
)
def test_wrong_document_is_refused(typed: str) -> None:
    with pytest.raises(ValueError, match="CPF ou CNPJ"):
        validators.document(typed)


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("(11) 98765-4321", "+5511987654321"),
        ("+55 11 3456-7890", "+551134567890"),
        ("+351 912 345 678", "+351912345678"),
    ],
)
def test_phone_is_stored_in_e164(typed: str, stored: str) -> None:
    assert validators.phone(typed) == stored


@pytest.mark.parametrize("typed", ["98765-4321", "(11) 1234-5678", "(01) 98765-4321", "telefone"])
def test_wrong_phone_is_refused(typed: str) -> None:
    with pytest.raises(ValueError, match="DDD"):
        validators.phone(typed)


@pytest.mark.parametrize(
    "url",
    [
        "http://instagram.com/x",
        "javascript:alert(1)",
        "https://user@instagram.com/x",
        "https://instagram.com.golpe.com/x",
        "https://falsoinstagram.com/x",
        "https://localhost/x",
    ],
)
def test_social_link_needs_the_real_host(url: str) -> None:
    with pytest.raises(ValueError, match="Informe um endereço"):
        validators.social_url("instagram", url)


@pytest.mark.parametrize("color", ["#1f6f4a", "#d9f26b", "#777777", "#ffffff", "#000000"])
def test_text_is_readable_on_any_color(color: str) -> None:
    assert validators.contrast(color, validators.text_on(color)) >= 4.5


def test_color_warnings() -> None:
    assert validators.color_warnings("#1f6f4a", "#d9f26b") == []
    assert len(validators.color_warnings("#ffff00", "#ffff00")) == 2


@pytest.mark.parametrize(
    ("kind", "typed", "stored"),
    [
        ("cpf", "529.982.247-25", "52998224725"),
        ("email", "Caixa@Arena.com.br", "caixa@arena.com.br"),
        ("phone", "(11) 98765-4321", "+5511987654321"),
        ("random", "5B0C7C2E2F5E4D1A9D570D4F3A4F8A11", "5b0c7c2e-2f5e-4d1a-9d57-0d4f3a4f8a11"),
        ("cnpj", "529.982.247-25", None),
        ("email", "caixa", None),
        ("random", "chave", None),
    ],
)
def test_pix_key(kind: Any, typed: str, stored: str | None) -> None:
    if stored is None:
        with pytest.raises(ValueError, match=r"\w"):
            normalize_pix_key(kind, typed)
    else:
        assert normalize_pix_key(kind, typed) == stored


# Módulos: os três conceitos ---------------------------------------------------------------


@pytest.mark.parametrize("in_plan", [True, False])
@pytest.mark.parametrize("exception", [None, "grant", "deny"])
@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("ready", [True, False])
def test_module_concepts(in_plan: bool, exception: Any, enabled: bool, ready: bool) -> None:
    pending = () if ready else (Pending("x", "Falta x."),)
    facts = ModuleFacts("m", in_plan, exception, enabled, pending=pending)
    state = evaluate({"m": facts})["m"]
    available = exception == "grant" or (in_plan and exception != "deny")
    assert state.available == available
    assert state.enabled == enabled
    assert state.effective == (available and enabled)
    assert state.operational == (available and enabled and ready)


def test_module_stops_with_its_dependency() -> None:
    def states(base_enabled: bool, base_in_plan: bool = True) -> Mapping[str, Any]:
        return evaluate(
            {
                "finance": ModuleFacts("finance", base_in_plan, None, base_enabled),
                "online": ModuleFacts("online", True, None, True, depends_on="finance"),
            }
        )

    assert states(True)["online"].effective
    assert states(True)["finance"].required_by == ("online",)
    assert not states(False)["online"].effective
    assert not states(True, base_in_plan=False)["online"].effective
    # A escolha da arena continua guardada para quando a base voltar.
    assert states(False)["online"].enabled


# Horários ---------------------------------------------------------------------------------

DAYTIME, LATE = Range(480, 1320), Range(840, 1500)
WEEK = {day: (DAYTIME,) for day in range(7)} | {5: (LATE,)}


def calendar(**changes: Any) -> Calendar:
    base: dict[str, Any] = {
        "arena_week": WEEK, "court_week": None, "arena_dates": {}, "court_dates": {},
    }  # fmt: skip
    return Calendar(**(base | changes))


def test_most_specific_schedule_wins() -> None:
    own, closed, short = {5: (Range(600, 720),)}, Special(()), Special((Range(540, 600),))
    levels = [
        calendar(),
        calendar(court_week=own),
        calendar(court_week=own, arena_dates={FRIDAY: closed}),
        calendar(court_week=own, arena_dates={FRIDAY: closed}, court_dates={FRIDAY: short}),
    ]
    found = [day_schedule(level, FRIDAY) for level in levels]
    assert [f.source for f in found] == ["arena_week", "court_week", "arena_date", "court_date"]
    assert [f.ranges for f in found] == [(LATE,), (Range(600, 720),), (), (Range(540, 600),)]


def test_empty_court_week_is_closed_and_not_inherited() -> None:
    assert day_schedule(calendar(court_week={}), FRIDAY).ranges == ()


def test_range_past_midnight_reaches_the_next_day() -> None:
    assert open_ranges(calendar(), SATURDAY) == [Range(0, 60), DAYTIME]
    assert open_ranges(calendar(), FRIDAY) == [LATE]
    # A faixa de sexta continua valendo na madrugada, mesmo com o sábado fechado.
    closed = calendar(arena_dates={SATURDAY: Special(())})
    assert open_ranges(closed, SATURDAY) == [Range(0, 60)]


def test_touching_ranges_are_joined() -> None:
    week = {5: (Range(840, 1500),), 6: (Range(60, 600), Range(600, 900))}
    assert open_ranges(calendar(arena_week=week), SATURDAY) == [Range(0, 900)]


@pytest.mark.parametrize(
    ("week", "conflict"),
    [
        ({1: (Range(480, 720), Range(720, 900))}, None),
        ({1: (Range(480, 721), Range(720, 900))}, 1),
        ({5: (LATE,), 6: (Range(60, 900),)}, None),
        ({5: (LATE,), 6: (Range(59, 900),)}, 6),
        # Do sábado para o domingo.
        ({6: (LATE,), 0: (Range(0, 900),)}, 0),
    ],
)
def test_overlap_counts_the_previous_night(week: Any, conflict: int | None) -> None:
    assert overlapping_weekday(week) == conflict


def test_holidays() -> None:
    assert [easter(year) for year in (2024, 2025, 2026, 2027, 2038)] == [
        date(2024, 3, 31), date(2025, 4, 20), date(2026, 4, 5), date(2027, 3, 28),
        date(2038, 4, 25),
    ]  # fmt: skip
    found = {item.name: item for item in national_holidays(2027)}
    assert found["Carnaval (terça-feira)"].date == date(2027, 2, 9)
    assert found["Sexta-feira Santa"].date == date(2027, 3, 26)
    assert found["Corpus Christi"].date == date(2027, 5, 27)
    assert found["Corpus Christi"].is_optional and not found["Natal"].is_optional


# Regras de reserva ------------------------------------------------------------------------


def test_court_inherits_what_it_does_not_change() -> None:
    result = effective(DEFAULT_RULES, {"buffer_minutes": 15, "max_advance_days": None})
    assert result == DEFAULT_RULES | {"buffer_minutes": 15}


def test_zero_and_false_are_values_and_not_inheritance() -> None:
    base = DEFAULT_RULES | {"buffer_minutes": 15, "requires_approval": True}
    result = effective(base, {"buffer_minutes": 0, "requires_approval": False})
    assert (result["buffer_minutes"], result["requires_approval"]) == (0, False)


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({}, None),
        ({"max_duration_minutes": 30}, "max_duration_minutes"),
        ({"duration_step_minutes": 45}, "duration_step_minutes"),
        ({"max_advance_days": 1, "min_advance_minutes": 1440}, "min_advance_minutes"),
    ],
)
def test_impossible_rules(change: dict[str, int], field: str | None) -> None:
    assert list(problems(DEFAULT_RULES | change)) == ([field] if field else [])


# Preços -----------------------------------------------------------------------------------

COURT, FOOTVOLLEY = uuid7(), uuid7()
EVERY_DAY = frozenset(range(7))


def rule(cents: int, start: int, end: int, **changes: Any) -> PriceRule:
    values: dict[str, Any] = {"id": uuid7(), "name": str(cents), "weekdays": EVERY_DAY}
    return PriceRule(price_cents=cents, start_minute=start, end_minute=end, **(values | changes))


def price(
    start: datetime, minutes: int, *rules: PriceRule, modality: UUID | None = FOOTVOLLEY
) -> Price:
    if start.tzinfo is None:
        start = start.replace(tzinfo=SAO_PAULO)
    # Soma no tempo real, e não no relógio, por causa do horário de verão.
    end = start.astimezone(UTC) + timedelta(minutes=minutes)
    return calculate(
        starts_at=start, ends_at=end, timezone=SAO_PAULO, base_price_cents=10000,
        rules=rules, court_id=COURT, modality_id=modality,
    )  # fmt: skip


def test_reservation_is_split_at_the_rule_limit() -> None:
    """O exemplo da seção 11.6 do PLAN.md."""
    found = price(datetime(2027, 1, 8, 17, 30), 90, rule(14000, 1080, 1440))
    assert found.total_cents == 19000
    assert [(line.minutes, line.price_cents) for line in found.lines] == [(30, 10000), (60, 14000)]


def test_without_rules_the_base_price_is_used() -> None:
    found = price(datetime(2027, 1, 8, 10), 90)
    assert (found.total_cents, len(found.lines), found.lines[0].rule_id) == (15000, 1, None)


def test_which_rule_wins() -> None:
    whole = {"start": 0, "end": 1440}
    anywhere = rule(1, **whole)
    modality = rule(2, **whole, modality_id=FOOTVOLLEY)
    court = rule(3, **whole, court_id=COURT)
    newer = rule(4, **whole, court_id=COURT)
    priority = rule(5, **whole, priority=1)
    start = datetime(2027, 1, 8, 10)
    order = [anywhere, modality, court, newer, priority]
    winners = [price(start, 60, *order[: n + 1]).total_cents for n in range(len(order))]
    assert winners == [1, 2, 3, 4, 5]
    # Regras de outra quadra ou modalidade não entram.
    assert price(start, 60, rule(9, **whole, court_id=uuid7())).total_cents == 10000
    assert price(start, 60, modality, modality=None).total_cents == 10000


def test_rule_past_midnight_belongs_to_its_first_day() -> None:
    friday_night = rule(20000, 1320, 1560, weekdays=frozenset({5}))
    assert price(datetime(2027, 1, 9, 0), 60, friday_night).total_cents == 20000
    assert price(datetime(2027, 1, 8, 0), 60, friday_night).total_cents == 10000
    assert price(datetime(2027, 1, 9, 1, 30), 60, friday_night).total_cents == 15000


def test_validity_includes_both_ends() -> None:
    only_friday = rule(5000, 0, 1440, valid_from=FRIDAY, valid_until=FRIDAY)
    found = [price(datetime(2027, 1, day, 10), 60, only_friday).total_cents for day in (7, 8, 9)]
    assert found == [10000, 5000, 10000]


def test_only_the_total_is_rounded() -> None:
    # Três trechos de 20 minutos: 33,33 + 33,33 + 33,33 centavos.
    rules = [rule(100, 600, 620), rule(100, 620, 640), rule(100, 640, 660)]
    found = price(datetime(2027, 1, 8, 10), 60, *rules)
    assert (found.total_cents, len(found.lines)) == (100, 3)
    assert price(datetime(2027, 1, 8, 10), 30, rule(101, 0, 1440)).total_cents == 51


def test_clock_changes_follow_the_real_duration() -> None:
    """Em 04/11/2018 os relógios de São Paulo pularam da meia-noite para a 01:00."""
    late = rule(20000, 60, 180)
    found = price(datetime(2018, 11, 3, 23), 120, late)
    # 23:00 às 24:00 pelo preço base, e depois 01:00 às 02:00 pela regra.
    assert found.total_cents == 30000
    assert sum(line.minutes for line in found.lines) == 120


# Imagens ----------------------------------------------------------------------------------


def picture(size: tuple[int, int], fmt: str = "PNG", mode: str = "RGB", **save: Any) -> bytes:
    buffer = io.BytesIO()
    Image.new(mode, size, (200, 30, 30) if mode == "RGB" else (200, 30, 30, 0)).save(
        buffer, fmt, **save
    )
    return buffer.getvalue()


def test_photo_gets_smaller_versions_and_never_grows() -> None:
    assert [v.width for v in images.process(picture((2000, 1000)), "photo").variants] == [
        480, 960, 1600,
    ]  # fmt: skip
    assert [v.width for v in images.process(picture((700, 300)), "photo").variants] == [480, 700]


def test_metadata_and_rotation_are_removed() -> None:
    exif = Image.Exif()
    exif[0x0112] = 6  # Rotação de 90 graus.
    exif[0x010F] = "Fabricante"
    found = images.process(picture((200, 100), "JPEG", exif=exif), "photo")
    assert (found.width, found.height) == (100, 200)
    saved = Image.open(io.BytesIO(found.variants[0].content))
    assert not saved.getexif()
    assert b"Fabricante" not in found.variants[0].content


def test_favicon_is_square_and_transparent() -> None:
    found = images.process(picture((400, 200), mode="RGBA"), "favicon")
    assert [(v.width, v.height, v.filename) for v in found.variants] == [
        (48, 48, "48.png"), (180, 180, "180.png"), (512, 512, "512.png"),
    ]  # fmt: skip


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>",
        picture((100, 100), "GIF"),
        picture((10, 10)),
        picture((200, 200))[:80],
        # Uma cor só: 81 megapixels em poucos bytes.
        picture((9000, 9000)),
    ],
    ids=["vazio", "svg", "gif", "pequena", "cortada", "enorme"],
)
def test_hostile_files_are_rejected(content: bytes) -> None:
    with pytest.raises(images.RejectedImage):
        images.process(content, "photo")


# Conteúdo das seções ----------------------------------------------------------------------


@pytest.mark.parametrize("kind", CONTENT_TYPES)
def test_every_section_can_be_empty_and_refuses_unknown_fields(kind: Any) -> None:
    assert CONTENT_TYPES[kind].model_validate({})
    with pytest.raises(ValidationError):
        CONTENT_TYPES[kind].model_validate({"script": "x"})


@pytest.mark.parametrize(
    "body",
    [
        "Texto <b>em html</b>",
        "<script>alert(1)</script>",
        "[clique](javascript:alert(1))",
        "[clique]( http://site.com)",
        "[x]\n\n[x]: javascript:alert(1)",
        "![foto](https://site.com/x.png)",
    ],
)
def test_text_does_not_carry_code(body: str) -> None:
    with pytest.raises(ValidationError):
        CONTENT_TYPES["about"].model_validate({"body": body})


def test_plain_text_and_https_links_are_accepted() -> None:
    body = "**Desde 2015**, com 3 < 5 quadras.\n\n- [Mapa](https://maps.example.com)"
    CONTENT_TYPES["about"].model_validate({"body": body})


def test_images_are_found_in_the_content() -> None:
    first, second = uuid7(), uuid7()
    assert image_ids({"image_id": str(first)}) == [first]
    assert image_ids({"image_ids": [str(first), str(second)]}) == [first, second]
    assert image_ids({"title": "x"}) == []


# Página pública ---------------------------------------------------------------------------


def test_days_with_the_same_value_are_grouped() -> None:
    week = {0: "b", 1: "a", 2: "a", 3: "c", 4: "a", 6: "b"}
    # Começa na segunda, e um dia sem valor fica de fora.
    assert group_days(week) == [((1, 2, 4), "a"), ((3,), "c"), ((6, 0), "b")]


def test_price_bands_are_joined_and_unpriced_ones_dropped() -> None:
    found = bands([Band(480, 600, 9000), Band(600, 1080, 9000), Band(1080, 1320, 12000)])
    assert found == (Band(480, 1080, 9000), Band(1080, 1320, 12000))
    # Um intervalo fechado separa, mesmo com o mesmo preço.
    assert len(bands([Band(480, 600, 9000), Band(660, 720, 9000)])) == 2
    assert bands([Band(480, 600, 0), Band(600, 660, 5000)]) == (Band(600, 660, 5000),)


@pytest.mark.parametrize(
    ("saved", "shown"),
    [
        ("+5511987654321", "(11) 98765-4321"), ("+551132654321", "(11) 3265-4321"),
        ("+351912345678", "+351912345678"),
    ],
)  # fmt: skip
def test_phone_label(saved: str, shown: str) -> None:
    assert validators.phone_label(saved) == shown


# Checklist inicial ------------------------------------------------------------------------


def test_setup_shows_only_the_steps_the_person_can_do() -> None:
    facts = dict.fromkeys(
        ("contact_and_city", "active_modality", "court_with_modality", "arena_hours",
         "court_with_price", "own_branding"), False,
    ) | {"court_with_modality": True}  # fmt: skip
    steps = setup.steps(facts, {"courts.manage", "customers.read"})
    assert [(step.key, step.done) for step in steps] == [("court", True), ("price", False)]
    assert setup.steps(facts, {"schedule.read"}) == []
