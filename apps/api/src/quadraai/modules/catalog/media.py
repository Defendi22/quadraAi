"""Imagens do tenant: envio direto ao armazenamento, validação no worker e publicação."""

from collections.abc import Collection, Mapping, Sequence
from typing import Any, Literal
from uuid import UUID, uuid7

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from quadraai.core import outbox, storage
from quadraai.core.db import transaction
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.logging import logger
from quadraai.core.scope import Scope
from quadraai.modules.catalog import images
from quadraai.modules.catalog.models import MediaAsset
from quadraai.modules.settings.changes import lock_tenant, record

Kind = Literal["photo", "logo", "favicon"]
# Um envio abandonado é apagado depois deste prazo.
_ABANDONED_SECONDS = 24 * 3600


def list_media(scope: Scope, *, before: UUID | None, limit: int) -> list[MediaAsset]:
    query = select(MediaAsset).where(MediaAsset.tenant_id == scope.tenant_id)
    if before:
        query = query.where(MediaAsset.id < before)
    return list(scope.db.scalars(query.order_by(MediaAsset.id.desc()).limit(limit)))


def get_media(scope: Scope, media_id: UUID, *, lock: bool = False) -> MediaAsset:
    query = select(MediaAsset).where(
        MediaAsset.tenant_id == scope.tenant_id, MediaAsset.id == media_id
    )
    asset = scope.db.scalar(query.with_for_update() if lock else query)
    if asset is None:
        raise not_found()
    return asset


def find_ready(scope: Scope, ids: Collection[UUID]) -> dict[UUID, MediaAsset]:
    """As imagens prontas entre as pedidas."""
    rows = scope.db.scalars(
        select(MediaAsset).where(
            MediaAsset.tenant_id == scope.tenant_id,
            MediaAsset.id.in_(ids),
            MediaAsset.status == "ready",
        )
    )
    return {row.id: row for row in rows}


def start_upload(
    scope: Scope, *, kind: Kind, mime_type: str, size_bytes: int, alt_text: str
) -> tuple[MediaAsset, str]:
    media_id = uuid7()
    asset = MediaAsset(
        id=media_id,
        tenant_id=scope.tenant_id,
        # O caminho é montado aqui. Nada do nome original do arquivo é usado.
        storage_key=f"tenants/{scope.tenant_id}/{media_id}",
        kind=kind,
        mime_type=mime_type,
        size_bytes=size_bytes,
        alt_text=alt_text,
        status="pending",
        created_by=scope.actor_id,
    )
    scope.db.add(asset)
    scope.db.flush()
    outbox.publish(
        scope.db, "media.expire", {"media_id": str(media_id)},
        tenant_id=scope.tenant_id, delay_seconds=_ABANDONED_SECONDS,
    )  # fmt: skip
    url = storage.signed_upload_url(asset.storage_key, mime_type=mime_type, size_bytes=size_bytes)
    return asset, url


def complete_upload(scope: Scope, media_id: UUID) -> MediaAsset:
    """Avisa que o envio terminou. Repetir a chamada não processa duas vezes."""
    asset = get_media(scope, media_id, lock=True)
    if asset.status == "pending":
        asset.status = "processing"
        scope.db.flush()
        outbox.publish(
            scope.db, "media.process", {"media_id": str(media_id)}, tenant_id=scope.tenant_id
        )
    return asset


def update_alt_text(scope: Scope, media_id: UUID, alt_text: str) -> MediaAsset:
    lock_tenant(scope)
    asset = get_media(scope, media_id, lock=True)
    if alt_text != asset.alt_text:
        changes = {"alt_text": [asset.alt_text, alt_text]}
        asset.alt_text = alt_text
        record(scope, "media.updated", "media", media_id, changes)
    return asset


def delete_media(scope: Scope, media_id: UUID) -> None:
    lock_tenant(scope)
    asset = get_media(scope, media_id, lock=True)
    payload = {"upload_key": asset.storage_key, "keys": [v["key"] for v in asset.variants]}
    scope.db.delete(asset)
    try:
        scope.db.flush()
    except IntegrityError as error:  # As FKs sabem onde a imagem é usada.
        raise ApiError(
            409, "media_in_use", "Esta imagem está em uso. Troque-a antes de apagar."
        ) from error
    outbox.publish(scope.db, "media.delete", payload, tenant_id=scope.tenant_id)
    record(scope, "media.deleted", "media", media_id)


def require_ready(
    scope: Scope,
    fields: Mapping[str, UUID | None] | Mapping[str, Sequence[UUID]],
    *,
    kinds: Sequence[Kind] = ("photo",),
) -> None:
    """Confere se cada imagem citada é deste tenant, do tipo certo e já foi processada."""
    for name, value in fields.items():
        wanted = [] if value is None else [value] if isinstance(value, UUID) else list(value)
        if len(set(wanted)) != len(wanted):
            raise invalid(**{name: "A mesma imagem foi escolhida mais de uma vez."})
        if not wanted:
            continue
        # A trava impede que a imagem seja apagada entre esta conferência e o COMMIT.
        found = scope.db.scalars(
            select(MediaAsset.id)
            .where(
                MediaAsset.tenant_id == scope.tenant_id,
                MediaAsset.id.in_(wanted),
                MediaAsset.kind.in_(kinds),
                MediaAsset.status == "ready",
            )
            .with_for_update(read=True, key_share=True)
        ).all()
        if len(found) != len(wanted):
            raise invalid(**{name: "Escolha uma imagem já processada desta arena."})


# Worker -----------------------------------------------------------------------------------


def _load(tenant_id: UUID, media_id: UUID) -> MediaAsset | None:
    with transaction("worker", tenant_id=tenant_id) as db:
        return db.scalar(
            select(MediaAsset).where(MediaAsset.tenant_id == tenant_id, MediaAsset.id == media_id)
        )


def _finish(tenant_id: UUID, media_id: UUID, **values: Any) -> bool:
    """Grava o resultado. Devolve False se a imagem foi apagada no meio do caminho."""
    with transaction("worker", tenant_id=tenant_id) as db:
        asset = db.scalar(
            select(MediaAsset)
            .where(MediaAsset.tenant_id == tenant_id, MediaAsset.id == media_id)
            .with_for_update()
        )
        if asset is None:
            return False
        for name, value in values.items():
            setattr(asset, name, value)
        return True


def process_upload(tenant_id: UUID, media_id: UUID) -> None:
    """Valida o conteúdo real e publica as versões. Pode ser repetido: o resultado é o mesmo."""
    asset = _load(tenant_id, media_id)
    if asset is None or asset.status != "processing":
        return
    try:
        content = storage.read_upload(asset.storage_key, max_bytes=images.MAX_BYTES)
        if content is None:
            raise images.RejectedImage("O arquivo não chegou. Envie de novo.")
        result = images.process(content, asset.kind)
    except images.RejectedImage as error:
        logger.info("media_rejected", extra={"tenant_id": tenant_id, "media_id": media_id})
        _finish(tenant_id, media_id, status="rejected", rejection_reason=str(error))
        storage.delete_upload(asset.storage_key)
        return

    variants: list[dict[str, Any]] = []
    for item in result.variants:
        key = f"{asset.storage_key}/{item.filename}"
        storage.publish_media(key, item.content, item.mime_type)
        variants.append({"key": key, "width": item.width, "height": item.height})
    saved = _finish(
        tenant_id, media_id,
        status="ready", width=result.width, height=result.height, variants=variants,
    )  # fmt: skip
    if not saved:
        storage.delete_media([v["key"] for v in variants])
    # O original pode ter localização e outros dados do aparelho, então não é guardado.
    storage.delete_upload(asset.storage_key)


def expire_upload(tenant_id: UUID, media_id: UUID) -> None:
    """Apaga o registro e o arquivo de um envio que nunca foi concluído."""
    with transaction("worker", tenant_id=tenant_id) as db:
        asset = db.scalar(
            select(MediaAsset)
            .where(
                MediaAsset.tenant_id == tenant_id,
                MediaAsset.id == media_id,
                MediaAsset.status.in_(("pending", "rejected")),
            )
            .with_for_update()
        )
        if asset is None:
            return
        key = asset.storage_key
        db.delete(asset)
    storage.delete_upload(key)


def delete_files(upload_key: str, keys: list[str]) -> None:
    storage.delete_upload(upload_key)
    storage.delete_media(keys)
