"""Limite de requisições em andamento."""

from anyio import CapacityLimiter
from starlette.types import ASGIApp, Receive, Scope, Send


class Admission:
    """Só deixa entrar o que as conexões com o banco conseguem atender.

    Uma requisição do painel segura a conexão entre etapas, e cada etapa precisa de uma thread. Sem
    o limite, quem espera por conexão ocupa todas as threads e quem já tem uma não consegue
    terminar: ninguém anda até o tempo limite. Aqui a espera não ocupa thread nem conexão.
    """

    def __init__(self, app: ASGIApp, *, limit: int) -> None:
        self.app = app
        self.limiter = CapacityLimiter(limit)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # A verificação de saúde não pode esperar atrás do movimento.
        if scope["type"] != "http" or scope["path"].startswith("/api/health/"):
            await self.app(scope, receive, send)
            return
        async with self.limiter:
            await self.app(scope, receive, send)
