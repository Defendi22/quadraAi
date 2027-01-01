"""Erros da API no formato application/problem+json (PLAN.md, seção 15.1)."""

from collections.abc import Sequence
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from quadraai.core import metrics
from quadraai.core.logging import logger, request_id_var


class ApiError(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        detail: str,
        *,
        fields: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.detail = detail
        self.fields = fields
        self.headers = headers


def not_found() -> ApiError:
    # Também usado para recursos de outro tenant: nunca revelamos que existem.
    return ApiError(404, "not_found", "Não encontramos o que você procura.")


def invalid(**fields: str) -> ApiError:
    """Regra de negócio que se explica melhor ao lado do campo."""
    return ApiError(422, "validation_error", "Confira os campos destacados.", fields=fields)


def problem(
    status: int,
    code: str,
    detail: str,
    fields: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    body: dict[str, Any] = {
        "type": "about:blank",
        "status": status,
        "code": code,
        "detail": detail,
        "request_id": request_id_var.get(),
    }
    if fields:
        body["fields"] = fields
    return JSONResponse(body, status, headers, media_type="application/problem+json")


_MESSAGES = {
    "missing": "Preencha este campo.",
    "string_too_short": "O texto está curto demais.",
    "string_too_long": "O texto está longo demais.",
    "extra_forbidden": "Este campo não é aceito.",
    "string_pattern_mismatch": "O formato não é válido.",
}


_MESSAGES_WITH_LIMIT = {
    "greater_than_equal": "O mínimo é {ge}.",
    "less_than_equal": "O máximo é {le}.",
    "too_long": "O máximo é de {max_length} itens.",
    "too_short": "Inclua pelo menos {min_length}.",
}


def describe(errors: Sequence[Any], *, skip: int = 0, prefix: str | None = None) -> dict[str, str]:
    """Converte os erros do Pydantic em {campo: mensagem em português}."""
    fields: dict[str, str] = {}
    for error in errors:
        path = [str(part) for part in error["loc"][skip:]]
        name = ".".join([prefix, *path] if prefix else path) or "body"
        kind = error["type"]
        message = _MESSAGES.get(kind)
        if kind in _MESSAGES_WITH_LIMIT:
            message = _MESSAGES_WITH_LIMIT[kind].format(**error["ctx"])
        elif kind == "value_error":
            # Só as validações próprias trazem a exceção original, com texto em português.
            cause = error.get("ctx", {}).get("error")
            message = str(cause) if cause else "Informe um e-mail válido."
        fields[name] = message or "O valor não é válido."
    return fields


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        if exc.status == 409:
            metrics.CONFLICTS.labels(exc.code).inc()
        return problem(exc.status, exc.code, exc.detail, exc.fields, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        fields = describe(exc.errors(), skip=1)
        return problem(422, "validation_error", "Confira os campos destacados.", fields)

    @app.exception_handler(HTTPException)
    async def _http(_: Request, exc: HTTPException) -> JSONResponse:
        if exc.status_code == 404:
            return problem(404, "not_found", "Não encontramos o que você procura.")
        if exc.status_code == 405:
            return problem(405, "method_not_allowed", "Esta operação não é aceita.")
        return problem(exc.status_code, "http_error", "Não foi possível concluir a operação.")

    @app.exception_handler(Exception)
    async def _unexpected(_: Request, exc: Exception) -> JSONResponse:
        logger.error("unhandled_error", exc_info=exc)
        return problem(500, "internal_error", "Algo deu errado do nosso lado. Tente de novo.")
