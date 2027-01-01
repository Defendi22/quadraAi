"""Um dos processos de uma API com --workers, para test_metrics."""

from multiprocessing.synchronize import Event


def run(port: int, requests: int, ready: Event, stop: Event) -> None:
    # Como no Uvicorn, o código só é importado depois que o processo começou.
    from quadraai.core import metrics

    for _ in range(requests):
        metrics.observe_request("/api/teste", "GET", 200, 0.01)
    metrics.CONNECTIONS.labels("api").set(requests)
    close = metrics.serve(port)
    ready.set()
    stop.wait(30)
    close()
