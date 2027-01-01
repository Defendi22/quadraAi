"""Barreira invisível contra robôs, sem script nem serviço de fora (PLAN.md, seção 11.9).

O bilhete sai junto com o preço e volta com o formulário. Só a API consegue emitir um, ele vale
para uma arena e por pouco tempo, e cada um cria no máximo uma reserva. Quem quiser criar muitas
precisa pedir muitos, e os pedidos têm limite.
"""

import json
import secrets
import time
from uuid import UUID

from quadraai.core import security
from quadraai.core.errors import ApiError

# Ninguém lê o resumo e escreve nome e celular tão rápido.
MIN_SECONDS = 2
MAX_SECONDS = 2 * 60 * 60


def issue(tenant_id: UUID) -> str:
    return security.encrypt(
        json.dumps({"for": f"booking:{tenant_id}", "at": time.time(), "key": secrets.token_hex(16)})
    )


def read(tenant_id: UUID, ticket: str) -> str:
    """A chave que o bilhete carrega."""
    try:
        found = json.loads(security.decrypt(ticket))
        issued, key = float(found["at"]), str(found["key"])
        valid = found["for"] == f"booking:{tenant_id}"
    except security.InvalidToken, ValueError, KeyError, TypeError:
        valid = False
    elapsed = time.time() - issued if valid else 0
    if not valid or elapsed > MAX_SECONDS:
        raise ApiError(
            422, "form_expired", "A página ficou aberta muito tempo. Confira os dados e envie."
        )
    # Negativo é o relógio do servidor que foi acertado: não é culpa de quem está reservando.
    if 0 <= elapsed < MIN_SECONDS:
        raise ApiError(429, "too_fast", "Confira os dados e envie de novo.")
    return key
