from typing import Annotated

from fastapi import APIRouter, Header, Response

from quadraai.core.schemas import Output
from quadraai.modules.domains import service

router = APIRouter(prefix="/api/public", tags=["público"])


class PublicSiteOutput(Output):
    name: str
    slug: str
    is_published: bool
    canonical_url: str
    is_canonical_host: bool


@router.get("/site")
def site(
    response: Response,
    # Definido só pelo Nginx e pelo SSR (ADR-008). O Host comum é ignorado.
    x_tenant_host: Annotated[str | None, Header(include_in_schema=False)] = None,
) -> PublicSiteOutput:
    """Dados públicos da arena do endereço acessado."""
    response.headers["Cache-Control"] = "no-store"
    return PublicSiteOutput.model_validate(service.public_site(x_tenant_host))
