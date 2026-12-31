"""O site de um endereço, como o visitante recebe (PLAN.md, seção 8.5)."""

from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from zoneinfo import ZoneInfo

from quadraai.core.config import get_settings
from quadraai.core.db import transaction
from quadraai.core.scope import Scope
from quadraai.modules.domains import service as domains
from quadraai.modules.landing import page
from quadraai.modules.landing.page_schemas import Page
from quadraai.modules.settings import entitlements


@dataclass(frozen=True)
class Site:
    name: str
    slug: str
    is_published: bool
    canonical_url: str
    is_canonical_host: bool
    # Nula antes da publicação e nos endereços que só redirecionam.
    page: Page | None


def load(raw_host: str | None, known_etag: str | None) -> tuple[str, Site | None]:
    """O ETag e o site. Sem o site quando quem pergunta já tem esta versão."""
    with transaction("api") as db:
        address = domains.open_address(db, raw_host)
        tenant = address.tenant
        scope = Scope(db, tenant.id, actor_id=None)
        # Lido antes do conteúdo: uma alteração no meio do caminho só faz a próxima visita reler.
        etag = _etag(scope, address)
        if known_etag and etag in {x.strip().removeprefix("W/") for x in known_etag.split(",")}:
            return etag, None
        published = tenant.published_at is not None
        return etag, Site(
            name=tenant.name,
            slug=tenant.slug,
            is_published=published,
            canonical_url=address.canonical_url,
            is_canonical_host=address.is_canonical,
            page=page.published(scope) if published and address.is_canonical else None,
        )


def _etag(scope: Scope, address: domains.Address) -> str:
    """Tudo o que muda a página: o que a arena salva, e o que muda sozinho com o tempo."""
    tenant = address.tenant
    parts = (
        get_settings().release,
        address.hostname,
        address.canonical_url,
        tenant.config_version,
        # Preços com data de início ou de fim.
        datetime.now(ZoneInfo(tenant.timezone)).date(),
        # Módulos liberados por prazo.
        entitlements.expired_exceptions(scope.db, scope.tenant_id),
    )
    return f'"{sha256("|".join(map(str, parts)).encode()).hexdigest()[:32]}"'
