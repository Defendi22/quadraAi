"""Aplicação FastAPI."""

import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from uuid import uuid7

from fastapi import FastAPI, Request, Response
from sqlalchemy import text

from quadraai.core.config import get_settings
from quadraai.core.db import assert_safe_role, get_engine, transaction
from quadraai.core.errors import install_error_handlers
from quadraai.core.logging import configure_logging, logger, request_id_var
from quadraai.modules.domains.router import router as public_router
from quadraai.modules.identity.router import auth_router, tenant_router
from quadraai.modules.platform.router import router as platform_router


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    configure_logging()
    # A API não sobe com um papel que ignore o RLS (ADR-012).
    assert_safe_role(get_engine("api"))
    assert_safe_role(get_engine("platform"))
    yield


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
    )
    install_error_handlers(app)

    @app.middleware("http")
    async def observe(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = str(uuid7())
        request_id_var.set(request_id)
        started = time.perf_counter()
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        response.headers.setdefault("Cache-Control", "no-store")
        route = request.scope.get("route")
        logger.info(
            "request",
            extra={
                "method": request.method,
                # O modelo da rota, e não o caminho, para não registrar identificadores.
                "route": getattr(route, "path", "unmatched"),
                "status": response.status_code,
                "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                "tenant_id": getattr(request.state, "tenant_id", None),
            },
        )
        return response

    @app.get("/api/health/live", tags=["saúde"])
    def live() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/health/ready", tags=["saúde"])
    def ready() -> dict[str, str]:
        with transaction("api") as db:
            db.execute(text("SELECT 1"))
        return {"status": "ok"}

    app.include_router(public_router)
    app.include_router(auth_router)
    app.include_router(tenant_router)
    app.include_router(platform_router)
    return app
