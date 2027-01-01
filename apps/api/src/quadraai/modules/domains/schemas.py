from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import StringConstraints

from quadraai.core.schemas import Input, Output
from quadraai.modules.domains.lifecycle import Reason, Status


class AddDomainInput(Input):
    hostname: Annotated[str, StringConstraints(min_length=1, max_length=300)]


class DomainRecordOutput(Output):
    """Um registro a criar no DNS da arena, e se já o encontramos."""

    type: Literal["TXT", "CNAME", "A"]
    name: str
    value: str
    purpose: str
    optional: bool
    state: Literal["ok", "waiting", "wrong"]
    message: str | None


class ArenaDomainOutput(Output):
    id: UUID
    hostname: str
    # O mesmo domínio sem www, que só redireciona.
    root_hostname: str | None
    url: str
    kind: Literal["platform", "custom"]
    status: Status
    # Por que parou, quando a situação sozinha não explica.
    reason: Reason | None
    is_primary: bool
    can_be_primary: bool
    # Há um pedido de conferência em andamento.
    checking: bool
    last_checked_at: datetime | None
    # Até quando agir, antes de a verificação ou o endereço cair.
    deadline: datetime | None
    records: list[DomainRecordOutput]


class ArenaDomainsOutput(Output):
    # Está no plano, e está ligado em Módulos.
    module_available: bool
    module_enabled: bool
    items: list[ArenaDomainOutput]
