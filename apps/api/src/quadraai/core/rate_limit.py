"""Limite de tentativas com contadores no PostgreSQL (ADR-010)."""

import hashlib
import time

from sqlalchemy import text

from quadraai.core.db import transaction
from quadraai.core.errors import ApiError


def hit(scope: str, subject: str, *, limit: int, window_seconds: int) -> int:
    """Conta uma tentativa, recusa acima do limite e diz quantas já foram.

    Usa transação própria: a contagem precisa valer mesmo se a operação falhar.
    """
    now = int(time.time())
    window = now - now % window_seconds
    # O assunto pode ser um e-mail ou IP, então só o hash é gravado.
    bucket = f"{scope}:{hashlib.sha256(subject.encode()).hexdigest()}"
    with transaction("api") as db:
        count = db.execute(
            text(
                """
                INSERT INTO rate_limits (bucket, window_start, hits, expires_at)
                VALUES (:bucket, to_timestamp(:window), 1, to_timestamp(:expires))
                ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1
                RETURNING hits
                """
            ),
            {"bucket": bucket, "window": window, "expires": window + window_seconds},
        ).scalar_one()
    if count > limit:
        raise ApiError(
            429,
            "rate_limited",
            "Muitas tentativas. Aguarde um pouco e tente de novo.",
            headers={"Retry-After": str(window + window_seconds - now)},
        )
    return int(count)
