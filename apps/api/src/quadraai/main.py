"""Aplicação FastAPI."""

import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from functools import lru_cache
from uuid import uuid7

from fastapi import FastAPI, Request, Response
from fastapi.routing import APIRoute
from sqlalchemy import text

from quadraai.core import metrics
from quadraai.core.admission import Admission
from quadraai.core.config import get_settings
from quadraai.core.db import assert_safe_role, get_engine, transaction
from quadraai.core.errors import install_error_handlers
from quadraai.core.logging import configure_logging, logger, request_id_var
from quadraai.core.openapi import ERROR_RESPONSES, document
from quadraai.modules.catalog.router import platform_router as catalog_platform_router
from quadraai.modules.catalog.router import router as catalog_router
from quadraai.modules.customers.router import router as customers_router
from quadraai.modules.domains.router import internal_router
from quadraai.modules.domains.router import router as domains_router
from quadraai.modules.finance.router import router as finance_router
from quadraai.modules.identity.router import auth_router, tenant_router
from quadraai.modules.landing.router import public_router
from quadraai.modules.landing.router import router as landing_router
from quadraai.modules.notifications.router import router as notifications_router
from quadraai.modules.platform.router import router as platform_router
from quadraai.modules.reservations.router import public_router as public_booking_router
from quadraai.modules.reservations.router import router as reservations_router
from quadraai.modules.scheduling.router import router as scheduling_router
from quadraai.modules.settings.router import router as settings_router

# Todas as rotas do painel. Os testes de isolamento e de permissão percorrem esta lista.
PANEL_ROUTERS = (
    tenant_router,
    settings_router,
    catalog_router,
    scheduling_router,
    landing_router,
    domains_router,
    finance_router,
    customers_router,
    reservations_router,
    notifications_router,
)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    configure_logging()
    # A API não sobe com um papel que ignore o RLS (ADR-012).
    assert_safe_role(get_engine("api"))
    assert_safe_role(get_engine("platform"))
    close_metrics = metrics.serve(get_settings().metrics_port)
    yield
    close_metrics()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="QuadraAI",
        version="0.1.0",
        lifespan=lifespan,
        openapi_url="/api/openapi.json" if settings.docs_enabled else None,
        # A página de documentação do FastAPI carrega scripts de fora, que a CSP bloqueia.
        docs_url=None,
        redoc_url=None,
        # Nomes curtos no cliente gerado para o frontend.
        generate_unique_id_function=lambda route: route.name,
        responses=ERROR_RESPONSES,
    )
    install_error_handlers(app)

    # O excedente do pool fica para quem abre uma segunda transação no meio da primeira.
    # Na fila cabem uns dois segundos de trabalho de um processo.
    app.add_middleware(Admission, limit=settings.db_pool_size, queue=settings.db_pool_size * 8)

    @app.middleware("http")
    async def observe(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = str(uuid7())
        request_id_var.set(request_id)
        started = time.perf_counter()

        def finish(status: int) -> None:
            seconds = time.perf_counter() - started
            # O modelo da rota, e não o caminho, para não registrar identificadores.
            route = getattr(request.scope.get("route"), "path", "unmatched")
            metrics.observe_request(route, request.method, status, seconds)
            logger.info(
                "request",
                extra={
                    "method": request.method,
                    "route": route,
                    "status": status,
                    "duration_ms": round(seconds * 1000, 1),
                    "tenant_id": getattr(request.state, "tenant_id", None),
                },
            )

        try:
            response = await call_next(request)
        except Exception:
            # A resposta 500 nasce depois daqui.
            finish(500)
            raise
        response.headers["X-Request-ID"] = request_id
        response.headers.setdefault("Cache-Control", "no-store")
        finish(response.status_code)
        return response

    @app.get("/api/health/live", tags=["saúde"])
    def live() -> dict[str, str]:
        """O processo está de pé."""
        return {"status": "ok"}

    @app.get("/api/health/ready", tags=["saúde"])
    def ready() -> dict[str, str]:
        """O processo está de pé e fala com o banco."""
        with transaction("api") as db:
            db.execute(text("SELECT 1"))
        return {"status": "ok"}

    routers = (
        public_router, public_booking_router, internal_router, auth_router, *PANEL_ROUTERS,
        platform_router, catalog_platform_router,
    )  # fmt: skip
    for router in routers:
        app.include_router(router)
    documented = [
        route for router in (app.router, *routers) for route in router.routes
        if isinstance(route, APIRoute) and route.include_in_schema
    ]  # fmt: skip
    contract = lru_cache(lambda: document(app, documented))
    app.openapi = contract  # type: ignore[method-assign]
    return app
