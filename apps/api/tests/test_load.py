"""Muitas requisições ao mesmo tempo em um processo só."""

import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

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
