"""Console da plataforma: planos, contratos, exceções, domínios e indicadores."""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from typing import Any
from uuid import uuid7

import pytest
from sqlalchemy import text

from .test_reservations import create_venue
from .world import Arena, World

BASE = "/api/platform"
PLAN = {
    "name": "Plano de teste",
    "description": "Só para o teste.",
    "price_cents": 19_900,
    "modules": ["online_booking", "finance"],
    "limits": {"active_courts": 4, "staff_users": None},
}


def call(world: World, method: str, path: str, body: Any = None) -> tuple[int, Any]:
    response = world.client.request(method, BASE + path, headers=world.admin_headers, json=body)
    return response.status_code, response.json() if response.content else None


def ok(world: World, method: str, path: str, body: Any = None) -> Any:
    status, data = call(world, method, path, body)
    assert status < 300, data
    return data


def new_plan(world: World, **changes: Any) -> Any:
    return ok(world, "POST", "/plans", PLAN | {"name": f"Plano {uuid7().hex[-8:]}"} | changes)


def edit_plan(world: World, plan: Any, **changes: Any) -> tuple[int, Any]:
    keys = ("name", "description", "price_cents", "is_active", "modules", "limits", "version")
    return call(world, "PUT", f"/plans/{plan['id']}", {k: plan[k] for k in keys} | changes)


def contract(world: World, arena: Arena, **changes: Any) -> tuple[int, Any]:
    now = ok(world, "GET", f"/tenants/{arena.id}")["subscription"]
    del now["situation"]
    return call(world, "PUT", f"/tenants/{arena.id}/subscription", now | changes)


def right(world: World, arena: Arena, kind: str, key: str) -> Any:
    rights = ok(world, "GET", f"/tenants/{arena.id}/entitlements")
    return next(item for item in rights[kind] if item["key"] == key)


# Planos -----------------------------------------------------------------------------------


def test_new_plan_can_be_contracted(world: World) -> None:
    plan = new_plan(world, name="Plano São José")
    assert plan["code"] == "plano-sao-jose"
    assert (plan["arenas"], plan["limits"]) == (0, {"active_courts": 4, "staff_users": None})
    arena = world.create_arena("Arena do Plano Novo", plan="plano-sao-jose")
    detail = ok(world, "GET", f"/tenants/{arena.id}")
    assert detail["plan_name"] == "Plano São José"
    assert detail["subscription"]["contracted_price_cents"] == 19_900
    listed = next(item for item in ok(world, "GET", "/plans") if item["id"] == plan["id"])
    assert (listed["arenas"], sorted(listed["modules"])) == (1, ["finance", "online_booking"])


def test_editing_a_plan_reaches_its_arenas_but_not_their_price(world: World) -> None:
    plan = new_plan(world)
    panel = world.panel(plan=plan["code"])
    other = world.panel()
    versions = world.config_version(panel.arena), world.config_version(other.arena)
    status, edited = edit_plan(
        world, plan, price_cents=29_900, modules=["online_booking", "staff"],
        limits={"active_courts": 1, "staff_users": 5},
    )  # fmt: skip
    assert (status, edited["version"], edited["arenas"]) == (200, 2, 1)
    assert world.config_version(panel.arena) == versions[0] + 1
    assert world.config_version(other.arena) == versions[1]
    modules = {item["key"]: item["available"] for item in panel.get("/modules")}
    assert (modules["staff"], modules["finance"]) == (True, False)
    subscription = panel.get("/subscription")
    assert subscription["contracted_price_cents"] == 19_900
    assert subscription["limits"][0]["limit"] == 1

    # Só o preço: as arenas não mudam em nada.
    assert edit_plan(world, edited, price_cents=None)[1]["version"] == 3
    assert world.config_version(panel.arena) == versions[0] + 1


def test_plan_rules(world: World) -> None:
    plan = new_plan(world)
    status, body = call(world, "POST", "/plans", PLAN | {"name": plan["name"].upper()})
    assert (status, body["fields"]) == (409, {"name": "Já existe um plano com esse nome."})
    status, body = edit_plan(world, plan, modules=["online_payments"])
    assert status == 422
    assert body["fields"]["modules"] == "Pagamentos online precisa de Gestão financeira no plano."
    assert edit_plan(world, plan, modules=["inventado"])[0] == 422
    assert "limits.active_courts" in edit_plan(
        world, plan, limits={"active_courts": 0, "staff_users": 1}
    )[1]["fields"]  # fmt: skip
    # Salvar igual não gera versão, e a versão antiga é recusada.
    assert edit_plan(world, plan)[1]["version"] == 1
    assert edit_plan(world, plan, name=plan["name"] + " B")[0] == 200
    assert edit_plan(world, plan)[1]["code"] == "version_conflict"
    assert call(world, "PUT", f"/plans/{uuid7()}", PLAN | {"version": 1})[0] == 404


def test_plan_off_sale_keeps_who_has_it(world: World) -> None:
    plan = new_plan(world)
    arena = world.create_arena("Arena Antiga", plan=plan["code"])
    assert edit_plan(world, plan, is_active=False)[0] == 200
    # Quem já tem segue editando o contrato. Quem não tem não entra mais.
    assert contract(world, arena, contracted_price_cents=100)[0] == 200
    late = world.create_arena("Arena Nova Demais")
    assert "plan_id" in contract(world, late, plan_id=plan["id"])[1]["fields"]


def test_plan_changes_are_audited(world: World) -> None:
    plan = new_plan(world)
    edit_plan(world, plan, limits={"active_courts": None, "staff_users": None})
    changes = world.scalar(
        "SELECT changes FROM audit_logs WHERE action = 'plan.updated' AND entity_id = :p"
        " AND tenant_id IS NULL AND actor_user_id IS NOT NULL",
        p=plan["id"],
    )
    assert changes == {
        "limits": [
            {"active_courts": 4, "staff_users": None},
            {"active_courts": None, "staff_users": None},
        ]
    }


# Contratos --------------------------------------------------------------------------------


def test_contract_is_kept_by_hand(world: World) -> None:
    panel = world.panel()
    arena = panel.arena
    version = world.config_version(arena)
    status, detail = contract(
        world, arena, contracted_price_cents=25_000, current_period_end="2099-03-10",
        internal_note="Paga por transferência. Falar com a Célia.",
    )  # fmt: skip
    assert status == 200
    now = detail["subscription"]
    assert (now["situation"], now["version"], now["current_period_end"]) == (
        "current", 2, "2099-03-10",
    )  # fmt: skip
    assert now["internal_note"].startswith("Paga por")
    assert detail["history"][0]["action"] == "tenant.subscription_changed"
    assert detail["history"][0]["changes"]["contracted_price_cents"] == [None, 25_000]
    # Preço e data não mudam a página pública.
    assert world.config_version(arena) == version

    stale = {k: v for k, v in now.items() if k != "situation"} | {"version": 1}
    status, body = call(world, "PUT", f"/tenants/{arena.id}/subscription", stale)
    assert (status, body["code"]) == (409, "version_conflict")

    _, detail = contract(world, arena, plan_id=world.plan_id("inicial"))
    assert detail["plan_name"] == "Inicial"
    # O preço negociado continua: quem muda é quem edita o contrato.
    assert detail["subscription"]["contracted_price_cents"] == 25_000
    assert detail["history"][0]["changes"] == {"plan": ["Premium", "Inicial"]}
    assert world.config_version(arena) == version + 1


def test_arena_never_sees_the_contract_note(world: World) -> None:
    panel = world.panel()
    contract(world, panel.arena, internal_note="Cliente difícil")
    assert "difícil" not in str(panel.get("/subscription"))
    history = panel.get("/audit-logs")
    assert all("note" not in item["action"] for item in history["items"])
    # Nem uma consulta errada na API das arenas alcança a coluna.
    assert not world.scalar(
        "SELECT has_column_privilege('app_api', 'subscriptions', 'internal_note', 'SELECT')"
    )
    assert world.scalar(
        "SELECT has_column_privilege('app_api', 'subscriptions', 'plan_id', 'SELECT')"
    )


@pytest.mark.parametrize(
    "change,situation",
    [
        ({"status": "active", "current_period_end": 5}, "current"),
        ({"status": "active", "current_period_end": -3}, "overdue"),
        ({"status": "past_due", "current_period_end": 5}, "overdue"),
        ({"status": "trialing", "trial_ends_on": 5}, "trialing"),
        ({"status": "trialing", "trial_ends_on": -3}, "trial_ended"),
    ],
)
def test_situation_follows_the_calendar(
    world: World, change: dict[str, Any], situation: str
) -> None:
    arena = world.create_arena("Arena Prazo")
    body = {
        key: (date.today() + timedelta(days=value)).isoformat() if isinstance(value, int) else value
        for key, value in change.items()
    }
    status, detail = contract(world, arena, **body)
    assert (status, detail["subscription"]["situation"]) == (200, situation)
    group = "trialing" if situation == "trial_ended" else situation
    for name in ("current", "overdue", "trialing"):
        items = ok(world, "GET", f"/subscriptions?situation={name}&limit=100")["items"]
        found = [item["situation"] for item in items if item["tenant_id"] == str(arena.id)]
        assert found == ([situation] if name == group else [])


def test_trial_needs_an_end_and_keeps_one_date(world: World) -> None:
    arena = world.create_arena("Arena Teste Grátis")
    assert "trial_ends_on" in contract(world, arena, status="trialing")[1]["fields"]
    dates = {"trial_ends_on": "2099-01-01", "current_period_end": "2099-02-01"}
    trial = contract(world, arena, status="trialing", **dates)[1]["subscription"]
    assert (trial["trial_ends_on"], trial["current_period_end"]) == ("2099-01-01", None)
    paid = contract(world, arena, status="active", **dates)[1]["subscription"]
    assert (paid["trial_ends_on"], paid["current_period_end"]) == (None, "2099-02-01")


def test_subscriptions_come_by_due_date(world: World) -> None:
    for name, due in (("Arena Vence Depois", "2098-02-01"), ("Arena Vence Antes", "2098-01-01")):
        contract(world, world.create_arena(name), current_period_end=due)
    items: list[Any] = []
    offset: int | None = 0
    while offset is not None:
        page = ok(world, "GET", f"/subscriptions?limit=2&offset={offset}")
        items += page["items"]
        offset = page["next_offset"]
    assert len({item["tenant_id"] for item in items}) == len(items)
    dates = [item["due_on"] for item in items]
    known = [value for value in dates if value]
    assert known == sorted(known) and dates[: len(known)] == known


def test_metrics_count_only_what_is_billed(world: World) -> None:
    def metrics() -> Any:
        return ok(world, "GET", "/metrics")

    before = metrics()
    paying, trial, free = (world.create_arena(f"Arena Receita {n}") for n in range(3))
    contract(world, paying, contracted_price_cents=10_000)
    contract(
        world, trial, contracted_price_cents=9_000, status="trialing", trial_ends_on="2099-01-01"
    )
    after = metrics()
    delta = {key: after[key] - before[key] for key in after}
    assert delta == {
        "revenue_cents": 10_000, "paying": 1, "without_price": 1, "current": 2, "overdue": 0,
        "trialing": 1, "trial_ended": 0,
    }  # fmt: skip
    world.execute("UPDATE tenants SET status = 'suspended' WHERE id = :t", t=paying.id)
    assert metrics()["revenue_cents"] == before["revenue_cents"]
    # Arena cancelada sai de tudo.
    world.execute("UPDATE tenants SET status = 'cancelled' WHERE id = :t", t=free.id)
    assert metrics()["current"] == before["current"] + 1


def test_reservation_totals_sum_every_arena(world: World) -> None:
    def totals(days: int = 30) -> dict[str, int]:
        found: dict[str, int] = ok(world, "GET", f"/metrics/reservations?days={days}")
        return found

    before, wide = totals(), totals(90)
    venues = [create_venue(world) for _ in range(2)]
    games = [(0, "10:00", -24), (0, "11:00", -48), (1, "10:00", -24), (1, "11:00", -40 * 24)]
    for index, clock, hours in games:
        venues[index].shift(venues[index].book(clock)["id"], hours=hours)
    venues[0].shift(venues[0].ask("12:00"), hours=-72)
    # Jogo cancelado e jogo que ainda vai acontecer não entram.
    gone = venues[0].book("13:00")
    venues[0].panel.ok("POST", f"/reservations/{gone['id']}/cancel", {"reason": "Chuva"})
    world.execute(
        "UPDATE reservations SET starts_at = now() - interval '2 days',"
        " ends_at = now() - interval '1 day' WHERE id = :id",
        id=gone["id"],
    )
    venues[1].book("14:00")

    after = totals()
    assert {key: after[key] - before[key] for key in after} == {
        "total": 4, "previous": 1, "online": 1, "staff": 3, "recurring": 0, "arenas": 2,
    }  # fmt: skip
    assert totals(90)["total"] - wide["total"] == 5
    assert world.client.get("/api/platform/metrics/reservations").status_code == 401


# Direitos de uma arena --------------------------------------------------------------------


def test_entitlements_show_plan_exception_and_usage(world: World) -> None:
    panel = world.panel()
    for number in range(4):
        panel.ok("POST", "/courts", {"name": f"Quadra {number}"})
    contract(world, panel.arena, plan_id=world.plan_id("inicial"))
    courts = right(world, panel.arena, "limits", "active_courts")
    assert (courts["in_plan"], courts["limit"], courts["used"]) == (3, 3, 4)
    assert not right(world, panel.arena, "modules", "staff")["available"]

    url = f"/tenants/{panel.arena.id}/features"
    ok(world, "POST", url, {"module_key": "staff", "effect": "grant", "reason": "Cortesia"})
    ok(world, "POST", url, {"limit_key": "active_courts", "limit_value": None, "reason": "Acordo"})
    staff = right(world, panel.arena, "modules", "staff")
    assert (staff["in_plan"], staff["available"], staff["enabled"]) == (False, True, False)
    assert staff["exception"]["reason"] == "Cortesia"
    courts = right(world, panel.arena, "limits", "active_courts")
    assert (courts["in_plan"], courts["limit"]) == (3, None)

    # Exceção vencida continua à vista, sem valer.
    world.execute(
        "UPDATE tenant_features SET expires_at = now() - interval '1 day' WHERE tenant_id = :t",
        t=panel.arena.id,
    )
    staff = right(world, panel.arena, "modules", "staff")
    assert staff["exception"] and not staff["available"]
    assert call(world, "GET", f"/tenants/{uuid7()}/entitlements")[0] == 404


def test_console_counts_courts_without_reading_them(world: World) -> None:
    for column, allowed in (("status", True), ("name", False), ("base_price_cents", False)):
        assert allowed == world.scalar(
            "SELECT has_column_privilege('app_platform', 'courts', :c, 'SELECT')", c=column
        )
    for table in ("customers",):
        assert not world.scalar(
            "SELECT has_any_column_privilege('app_platform', :t, 'SELECT')", t=table
        )


# Domínios ---------------------------------------------------------------------------------


def domains(world: World, arena: Arena) -> dict[str, Any]:
    items = ok(world, "GET", f"/tenants/{arena.id}")["domains"]
    return {item["kind"]: item for item in items}


def site(world: World, host: str) -> Any:
    return world.client.get("/api/public/site", headers={"X-Tenant-Host": host})


def custom_domain(world: World, arena: Arena, *, verified: bool = True) -> str:
    """Domínio próprio no ar e principal, como a Fase 4 vai deixar."""
    hostname = f"www.{arena.slug}.com.br"
    world.panel(arena).ok("PUT", "/modules/custom_domain", {"enabled": True})
    world.execute("UPDATE tenant_domains SET is_primary = false WHERE tenant_id = :t", t=arena.id)
    world.execute(
        "INSERT INTO tenant_domains (tenant_id, hostname, kind, status, is_primary, verified_at)"
        " VALUES (:t, :h, 'custom', 'active', true, CASE WHEN :v THEN now() END)",
        t=arena.id, h=hostname, v=verified,
    )  # fmt: skip
    return hostname


def test_disabling_the_main_domain_hands_over_to_the_other(world: World) -> None:
    panel = world.panel()
    arena = panel.arena
    hostname = custom_domain(world, arena)
    own = f"{arena.slug}.localhost"
    assert site(world, own).json()["is_canonical_host"] is False

    url = f"/domains/{domains(world, arena)['custom']['id']}"
    detail = ok(world, "POST", f"{url}/disable", {"reason": "DNS sequestrado"})
    assert detail["history"][0]["reason"] == "DNS sequestrado"
    assert detail["history"][0]["changes"] == {"hostname": hostname}
    assert site(world, hostname).status_code == 404
    assert site(world, own).json()["is_canonical_host"] is True
    assert call(world, "POST", f"{url}/disable", {"reason": "De novo"})[0] == 409
    assert "sequestrado" not in str(panel.get("/audit-logs"))

    ok(world, "POST", f"{url}/activate", {"reason": "Resolvido"})
    assert site(world, hostname).status_code == 200
    # Voltar ao ar não toma o lugar do principal.
    assert site(world, own).json()["is_canonical_host"] is True
    assert call(world, "POST", f"{url}/activate", {"reason": "De novo"})[0] == 409


def test_arena_without_any_address_gets_it_back(world: World) -> None:
    panel = world.panel()
    url = f"/domains/{domains(world, panel.arena)['platform']['id']}"
    ok(world, "POST", f"{url}/disable", {"reason": "Uso indevido"})
    assert site(world, f"{panel.arena.slug}.localhost").status_code == 404
    assert panel.get("/context")["public_url"] is None
    detail = ok(world, "POST", f"{url}/activate", {"reason": "Conversado"})
    assert detail["domains"][0]["is_primary"]
    assert site(world, f"{panel.arena.slug}.localhost").status_code == 200


def test_reactivating_never_skips_checks(world: World) -> None:
    first, second = world.create_arena("Arena Um"), world.create_arena("Arena Dois")
    hostname = custom_domain(world, first, verified=False)
    url = f"/domains/{domains(world, first)['custom']['id']}"
    ok(world, "POST", f"{url}/disable", {"reason": "Teste"})
    ok(world, "POST", f"{url}/activate", {"reason": "Teste"})
    assert domains(world, first)["custom"]["status"] == "pending_verification"
    assert site(world, hostname).status_code == 404

    # Enquanto estava fora do ar, outra arena provou ser dona do endereço.
    world.execute(
        "UPDATE tenant_domains SET status = 'disabled', verified_at = now() WHERE hostname = :h",
        h=hostname,
    )
    world.execute(
        "INSERT INTO tenant_domains (tenant_id, hostname, kind, status, verified_at)"
        " VALUES (:t, :h, 'custom', 'active', now())", t=second.id, h=hostname,
    )  # fmt: skip
    status, body = call(world, "POST", f"{url}/activate", {"reason": "Teste"})
    assert (status, body["code"]) == (409, "hostname_taken")


def test_domain_list_searches_and_filters(world: World) -> None:
    arena = world.create_arena("Arena Endereços")
    hostname = custom_domain(world, arena)

    def found(query: str) -> list[str]:
        items = ok(world, "GET", f"/domains?{query}")["items"]
        return [item["hostname"] for item in items if item["tenant_id"] == str(arena.id)]

    assert found(f"search={hostname[4:]}") == [hostname]
    assert sorted(found("search=arena%20endere%C3%A7os")) == sorted(
        [hostname, f"{arena.slug}.localhost"]
    )
    assert found("kind=custom&limit=100") == [hostname]
    assert found("status=disabled") == []
    first = ok(world, "GET", "/domains?limit=1")
    second = ok(world, "GET", f"/domains?limit=1&cursor={first['next_cursor']}")
    assert first["items"][0]["id"] != second["items"][0]["id"]


# Concorrência -----------------------------------------------------------------------------


def test_editing_plan_and_contract_together_never_deadlocks(world: World) -> None:
    plan = new_plan(world)
    arena = world.create_arena("Arena Disputada", plan=plan["code"])
    plan_id, other = plan["id"], world.plan_id("inicial")
    with world.engine.connect() as console, world.engine.connect() as contracts:
        # Contrato: já travou a arena e vai gravar o plano dela.
        contracts.execute(text("SELECT 1 FROM tenants WHERE id = :t FOR UPDATE"), {"t": arena.id})
        with ThreadPoolExecutor(1) as pool:
            editing = pool.submit(edit_plan, world, plan, modules=["online_booking"])
            # Só segue quando a edição do plano já espera pela arena.
            for _ in range(100):
                waiting = console.execute(
                    text("SELECT count(*) FROM pg_locks WHERE NOT granted")
                ).scalar()
                console.rollback()
                if waiting:
                    break
                time.sleep(0.05)
            assert waiting
            for target in (other, plan_id):
                contracts.execute(
                    text("UPDATE subscriptions SET plan_id = :p WHERE tenant_id = :t"),
                    {"p": target, "t": arena.id},
                )
            contracts.commit()
            assert editing.result(timeout=10)[0] == 200
