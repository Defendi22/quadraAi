"""Limite de requisições em andamento."""

from anyio import CapacityLimiter
from starlette.types import ASGIApp, Receive, Scope, Send

from quadraai.core.errors import problem


class Admission:
    """Só deixa entrar o que as conexões com o banco conseguem atender.

    Uma requisição do painel segura a conexão entre etapas, e cada etapa precisa de uma thread. Sem
    o limite, quem espera por conexão ocupa todas as threads e quem já tem uma não consegue
    terminar: ninguém anda até o tempo limite. Aqui a espera não ocupa thread nem conexão.

    A fila também tem limite. Sem ele, com mais movimento do que a API aguenta, ela só cresce e
    todos esperam dezenas de segundos. Melhor recusar logo o excesso e atender bem os outros.
    """

    def __init__(self, app: ASGIApp, *, limit: int, queue: int) -> None:
        self.app = app
        self.limiter = CapacityLimiter(limit)
        self.queue = queue

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # A verificação de saúde não pode esperar atrás do movimento.
        if scope["type"] != "http" or scope["path"].startswith("/api/health/"):
            await self.app(scope, receive, send)
            return
        if self.limiter.statistics().tasks_waiting >= self.queue:
            refusal = problem(
                503, "overloaded", "Muito movimento agora. Tente de novo em alguns segundos.",
                headers={"Retry-After": "5"},
            )  # fmt: skip
            await refusal(scope, receive, send)
            return
        async with self.limiter:
            await self.app(scope, receive, send)
