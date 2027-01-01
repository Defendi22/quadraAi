"""Contrato publicado: completa o que o FastAPI não sabe descrever.

Cada rota ganha a permissão exigida, lida da própria dependência, e o formato real dos erros.
"""

from typing import Any

from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.openapi.utils import get_openapi
from fastapi.routing import APIRoute

from quadraai.core.schemas import Output


class ProblemOutput(Output):
    """Erro no formato application/problem+json."""

    type: str
    status: int
    # Estável, para o cliente decidir o que fazer. Por exemplo: version_conflict.
    code: str
    # Em português, pronto para ser mostrado.
    detail: str
    request_id: str | None
    # Mensagem por campo, quando o erro é do que foi enviado.
    fields: dict[str, str] | None = None


# Um só modelo para todos os erros. Substitui o 422 padrão do FastAPI, que a API não usa.
ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    "4XX": {"model": ProblemOutput, "description": "O pedido não foi aceito."}
}


def _access(dependant: Dependant) -> tuple[frozenset[str], str | None] | None:
    permissions = getattr(dependant.call, "required_permissions", None)
    if permissions:
        return permissions, getattr(dependant.call, "required_module", None)
    return next((found for child in dependant.dependencies if (found := _access(child))), None)


def document(app: FastAPI, routes: list[APIRoute]) -> dict[str, Any]:
    spec = get_openapi(title=app.title, version=app.version, routes=app.routes)
    for route in routes:
        for method in route.methods or ():
            operation = spec["paths"][route.path_format][method.lower()]
            operation["summary"] = operation.pop("description", route.name)
            if access := _access(route.dependant):
                permissions, module = access
                text = f"Permissão: {' ou '.join(sorted(permissions))}."
                operation["description"] = text + (f" Módulo: {module}." if module else "")
            errors = operation["responses"]["4XX"]
            errors["content"] = {"application/problem+json": errors["content"]["application/json"]}
    return spec
