"""Muitas requisições ao mesmo tempo em um processo só."""

import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import anyio
import httpx
from fastapi import FastAPI

from quadraai.core.admission import Admission
from quadraai.core.config import get_settings

from .world import World


def test_more_requests_than_connections(world: World) -> None:
    """Quem espera por conexão não pode ocupar a thread de quem precisa terminar."""
    panel = world.panel()
    panel.get("/context")
    amount = get_settings().db_pool_size * 8
    started = time.perf_counter()
    with ThreadPoolExecutor(amount) as pool:
        found = list(pool.map(lambda _: panel.call("GET", "/context"), range(amount)))
    assert Counter(r.status_code for r in found) == {200: amount}
    # Travado, só terminaria quando o banco ou o pool desistisse, depois de 10 segundos ou mais.
    assert time.perf_counter() - started < 9


def test_refuses_what_does_not_fit_in_the_queue() -> None:
    """Fila cheia: quem chega recebe 503 na hora, e tudo volta ao normal depois."""

    async def scenario() -> None:
        release = anyio.Event()
        inner = FastAPI()

        @inner.get("/api/slow")
        async def slow() -> None:
            await release.wait()

        @inner.get("/api/health/live")
        async def live() -> None:
            pass

        app = Admission(inner, limit=1, queue=2)
        transport = httpx.ASGITransport(app=app)
        statuses: list[int] = []
        async with httpx.AsyncClient(transport=transport, base_url="http://teste") as client:

            async def visit() -> None:
                statuses.append((await client.get("/api/slow")).status_code)

            async with anyio.create_task_group() as group:
                for _ in range(3):
                    group.start_soon(visit)
                with anyio.fail_after(5):
                    while app.limiter.statistics().tasks_waiting < 2:
                        await anyio.sleep(0.01)
                    refused = await client.get("/api/slow")
                    assert (await client.get("/api/health/live")).status_code == 200
                assert refused.status_code == 503
                assert refused.json()["code"] == "overloaded"
                assert refused.headers["Retry-After"] == "5"
                assert statuses == []
                release.set()
            assert statuses == [200, 200, 200]
            assert (await client.get("/api/slow")).status_code == 200

    anyio.run(scenario)
