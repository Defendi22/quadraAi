"""Modalidades, estrutura, serviços e quadras."""

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, delete, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import InstrumentedAttribute, Session

from quadraai.core.db import transaction
from quadraai.core.errors import ApiError, invalid, not_found
from quadraai.core.scope import Scope
from quadraai.modules.audit import service as audit
from quadraai.modules.catalog import media
from quadraai.modules.catalog.models import (
    Court,
    CourtMedia,
    CourtModality,
    FacilityCatalog,
    ModalityCatalog,
    TenantFacility,
    TenantModality,
    TenantService,
    TenantServiceMedia,
)
from quadraai.modules.catalog.schemas import (
    CreateCatalogItemInput,
    CreateCourtInput,
    CreateFacilityInput,
    CreateModalityInput,
    CreateServiceInput,
    FromCatalogInput,
    UpdateCatalogItemInput,
    UpdateCourtInput,
    UpdateFacilityInput,
    UpdateModalityInput,
    UpdateServiceInput,
)
from quadraai.modules.settings.changes import (
    check_version,
    diff,
    edit,
    lock_tenant,
    record,
    unique_name,
)
from quadraai.modules.settings.entitlements import require_room

type Item = type[TenantModality | TenantFacility | TenantService | Court]
# Uma arena não chega perto disso. É só uma barreira contra uso automatizado.
_MAX_ITEMS = 200


# Comum às quatro listas ---------------------------------------------------------------------


def _rows[T: (TenantModality, TenantFacility, TenantService, Court)](
    scope: Scope, model: type[T]
) -> list[T]:
    query = select(model).where(model.tenant_id == scope.tenant_id)
    if issubclass(model, TenantService | Court):
        query = query.where(model.archived_at.is_(None))
    return list(scope.db.scalars(query.order_by(model.position, model.id)))


def _row[T: (TenantModality, TenantFacility, TenantService, Court)](
    scope: Scope, model: type[T], item_id: UUID
) -> T:
    row = scope.db.scalar(
        select(model)
        .where(model.tenant_id == scope.tenant_id, model.id == item_id)
        .execution_options(populate_existing=True)
    )
    if row is None or (isinstance(row, TenantService | Court) and row.archived_at):
        raise not_found()
    return row


def _next_position(scope: Scope, model: Item) -> int:
    count, last = scope.db.execute(
        select(func.count(), func.max(model.position)).where(model.tenant_id == scope.tenant_id)
    ).one()
    if count >= _MAX_ITEMS:
        raise ApiError(409, "too_many_items", "Esta lista chegou ao tamanho máximo.")
    return 0 if last is None else last + 1


def _reorder(scope: Scope, model: Item, ids: Sequence[UUID], entity: str) -> None:
    lock_tenant(scope)
    rows = {row.id: row for row in _rows(scope, model)}  # type: ignore[type-var]
    if len(set(ids)) != len(ids) or set(ids) != set(rows):
        raise ApiError(
            409, "version_conflict", "A lista mudou. Atualize a página e ordene de novo."
        )
    if list(rows) == list(ids):
        return
    for position, item_id in enumerate(ids):
        rows[item_id].position = position
    record(scope, f"{entity}.reordered", entity)


def _from_catalog[T: (ModalityCatalog, FacilityCatalog)](
    scope: Scope, data: FromCatalogInput, model: type[T]
) -> dict[str, Any]:
    """Completa nome e ícone com os do catálogo. O item criado passa a ser da arena."""
    values = data.model_dump()
    if data.catalog_id:
        found = scope.db.scalar(select(model).where(model.id == data.catalog_id, model.is_active))
        if found is None:
            raise invalid(catalog_id="Escolha um item do catálogo.")
        values["name"] = values["name"] or found.name
        values["icon"] = values["icon"] or found.icon
    values["icon"] = values["icon"] or "custom"
    return values


# Modalidades ------------------------------------------------------------------------------


def list_modalities(scope: Scope) -> list[TenantModality]:
    return _rows(scope, TenantModality)


def create_modality(scope: Scope, data: CreateModalityInput) -> TenantModality:
    lock_tenant(scope)
    media.require_ready(scope, {"media_id": data.media_id})
    row = TenantModality(
        tenant_id=scope.tenant_id,
        position=_next_position(scope, TenantModality),
        **_from_catalog(scope, data, ModalityCatalog),
    )
    with unique_name("tenant_modalities_name"):
        scope.db.add(row)
        scope.db.flush()
    record(scope, "modality.created", "modality", row.id, {"name": [None, row.name]})
    return row


def update_modality(scope: Scope, modality_id: UUID, data: UpdateModalityInput) -> TenantModality:
    lock_tenant(scope)
    row = _row(scope, TenantModality, modality_id)
    values = data.values()
    media.require_ready(scope, {"media_id": values.get("media_id")})
    with unique_name("tenant_modalities_name"):
        edit(
            scope, row, values, version=data.version,
            action="modality.updated", entity_type="modality", entity_id=row.id,
        )  # fmt: skip
    return row


def reorder_modalities(scope: Scope, ids: Sequence[UUID]) -> list[TenantModality]:
    _reorder(scope, TenantModality, ids, "modality")
    return list_modalities(scope)


def modality_impact(scope: Scope, modality_id: UUID) -> dict[str, int]:
    _row(scope, TenantModality, modality_id)
    row = scope.db.execute(
        text(
            """
            WITH affected AS (
              SELECT c.id FROM courts c
              JOIN court_modalities x ON x.tenant_id = c.tenant_id AND x.court_id = c.id
              WHERE c.tenant_id = :t AND x.modality_id = :m AND c.archived_at IS NULL
            )
            SELECT
              (SELECT count(*) FROM affected) AS courts,
              (SELECT count(*) FROM affected a WHERE NOT EXISTS (
                 SELECT 1 FROM court_modalities x
                 JOIN tenant_modalities m ON m.tenant_id = x.tenant_id AND m.id = x.modality_id
                 WHERE x.tenant_id = :t AND x.court_id = a.id AND x.modality_id <> :m
                   AND m.is_active)) AS courts_without_other,
              (SELECT count(*) FROM pricing_rules
               WHERE tenant_id = :t AND modality_id = :m AND is_active) AS pricing_rules,
              (SELECT count(*) FROM reservations
               WHERE tenant_id = :t AND modality_id = :m AND ends_at > now()
                 AND status IN ('pending_approval', 'awaiting_payment', 'confirmed')
              ) AS upcoming_reservations
            """
        ),
        {"t": scope.tenant_id, "m": modality_id},
    ).one()
    return dict(row._mapping)


# Estrutura --------------------------------------------------------------------------------


def list_facilities(scope: Scope) -> list[TenantFacility]:
    return _rows(scope, TenantFacility)


def create_facility(scope: Scope, data: CreateFacilityInput) -> TenantFacility:
    lock_tenant(scope)
    row = TenantFacility(
        tenant_id=scope.tenant_id,
        position=_next_position(scope, TenantFacility),
        **_from_catalog(scope, data, FacilityCatalog),
    )
    with unique_name("tenant_facilities_name"):
        scope.db.add(row)
        scope.db.flush()
    record(scope, "facility.created", "facility", row.id, {"name": [None, row.name]})
    return row


def update_facility(scope: Scope, facility_id: UUID, data: UpdateFacilityInput) -> TenantFacility:
    lock_tenant(scope)
    row = _row(scope, TenantFacility, facility_id)
    with unique_name("tenant_facilities_name"):
        edit(
            scope, row, data.values(), version=data.version,
            action="facility.updated", entity_type="facility", entity_id=row.id,
        )  # fmt: skip
    return row


def delete_facility(scope: Scope, facility_id: UUID) -> None:
    lock_tenant(scope)
    row = _row(scope, TenantFacility, facility_id)
    scope.db.delete(row)
    record(scope, "facility.deleted", "facility", row.id, {"name": [row.name, None]})


def reorder_facilities(scope: Scope, ids: Sequence[UUID]) -> list[TenantFacility]:
    _reorder(scope, TenantFacility, ids, "facility")
    return list_facilities(scope)


# Listas ligadas: imagens e modalidades ----------------------------------------------------


def _linked(
    scope: Scope, model: type[CourtMedia | TenantServiceMedia | CourtModality], owner: str
) -> dict[UUID, list[UUID]]:
    """{dono: [ligados, em ordem]} de todo o tenant, em uma consulta."""
    owner_column = getattr(model, owner)
    target = model.modality_id if model is CourtModality else getattr(model, "media_id")  # noqa: B009
    order = target if model is CourtModality else getattr(model, "position")  # noqa: B009
    found: dict[UUID, list[UUID]] = {}
    for owner_id, linked_id in scope.db.execute(
        select(owner_column, target)
        .where(model.tenant_id == scope.tenant_id)
        .order_by(owner_column, order)
    ):
        found.setdefault(owner_id, []).append(linked_id)
    return found


def _replace_media(
    scope: Scope, model: type[CourtMedia | TenantServiceMedia], owner: str, owner_id: UUID,
    ids: Sequence[UUID],
) -> None:  # fmt: skip
    scope.db.execute(
        delete(model).where(model.tenant_id == scope.tenant_id, getattr(model, owner) == owner_id)
    )
    scope.db.add_all(
        model(**{owner: owner_id}, tenant_id=scope.tenant_id, media_id=media_id, position=index)
        for index, media_id in enumerate(ids)
    )
    scope.db.flush()


# Serviços ---------------------------------------------------------------------------------


def _check_price(mode: str, cents: int | None) -> None:
    if mode in ("fixed", "from") and cents is None:
        raise invalid(price_cents="Informe o preço.")
    if mode in ("on_request", "free") and cents is not None:
        raise invalid(price_cents="Esta forma de preço não usa valor.")


def list_services(scope: Scope) -> list[tuple[TenantService, list[UUID]]]:
    linked = _linked(scope, TenantServiceMedia, "service_id")
    return [(row, linked.get(row.id, [])) for row in _rows(scope, TenantService)]


def _service(scope: Scope, service_id: UUID) -> tuple[TenantService, list[UUID]]:
    row = _row(scope, TenantService, service_id)
    return row, _linked(scope, TenantServiceMedia, "service_id").get(row.id, [])


def create_service(scope: Scope, data: CreateServiceInput) -> tuple[TenantService, list[UUID]]:
    lock_tenant(scope)
    _check_price(data.price_mode, data.price_cents)
    media.require_ready(scope, {"media_ids": data.media_ids})
    row = TenantService(
        tenant_id=scope.tenant_id,
        position=_next_position(scope, TenantService),
        availability=data.availability.model_dump(exclude_none=True),
        **data.model_dump(exclude={"media_ids", "availability"}),
    )
    scope.db.add(row)
    scope.db.flush()
    _replace_media(scope, TenantServiceMedia, "service_id", row.id, data.media_ids)
    record(scope, "service.created", "service", row.id, {"name": [None, row.name]})
    return row, data.media_ids


def update_service(
    scope: Scope, service_id: UUID, data: UpdateServiceInput
) -> tuple[TenantService, list[UUID]]:
    lock_tenant(scope)
    row, current = _service(scope, service_id)
    check_version(row.version, data.version)
    values = data.values()
    if data.availability is not None:
        values["availability"] = data.availability.model_dump(exclude_none=True)
    wanted = values.pop("media_ids", current)
    price: dict[str, Any] = {"price_mode": row.price_mode, "price_cents": row.price_cents} | values
    _check_price(price["price_mode"], price["price_cents"])
    related = diff({"media_ids": current}, {"media_ids": wanted})
    if related:
        media.require_ready(scope, {"media_ids": wanted})
        _replace_media(scope, TenantServiceMedia, "service_id", row.id, wanted)
    edit(
        scope, row, values, version=data.version, related=related,
        action="service.updated", entity_type="service", entity_id=row.id,
    )  # fmt: skip
    return row, wanted


def archive_service(scope: Scope, service_id: UUID) -> None:
    lock_tenant(scope)
    row = _row(scope, TenantService, service_id)
    row.archived_at = datetime.now(UTC)
    _replace_media(scope, TenantServiceMedia, "service_id", row.id, [])
    record(scope, "service.archived", "service", row.id, {"name": [row.name, None]})


def reorder_services(scope: Scope, ids: Sequence[UUID]) -> list[tuple[TenantService, list[UUID]]]:
    _reorder(scope, TenantService, ids, "service")
    return list_services(scope)


# Quadras ----------------------------------------------------------------------------------

type CourtView = tuple[Court, list[UUID], list[UUID]]


def list_courts(scope: Scope) -> list[CourtView]:
    modalities = _linked(scope, CourtModality, "court_id")
    photos = _linked(scope, CourtMedia, "court_id")
    return [
        (row, modalities.get(row.id, []), photos.get(row.id, [])) for row in _rows(scope, Court)
    ]


def get_court(scope: Scope, court_id: UUID) -> CourtView:
    row = _row(scope, Court, court_id)
    return (
        row,
        _linked(scope, CourtModality, "court_id").get(row.id, []),
        _linked(scope, CourtMedia, "court_id").get(row.id, []),
    )


def _set_modalities(scope: Scope, court_id: UUID, ids: Sequence[UUID]) -> None:
    found = scope.db.scalars(
        select(TenantModality.id).where(
            TenantModality.tenant_id == scope.tenant_id, TenantModality.id.in_(ids)
        )
    ).all()
    if len(found) != len(ids):
        raise invalid(modality_ids="Escolha modalidades desta arena, sem repetir.")
    scope.db.execute(
        delete(CourtModality).where(
            CourtModality.tenant_id == scope.tenant_id, CourtModality.court_id == court_id
        )
    )
    scope.db.add_all(
        CourtModality(tenant_id=scope.tenant_id, court_id=court_id, modality_id=modality_id)
        for modality_id in ids
    )
    scope.db.flush()


def create_court(scope: Scope, data: CreateCourtInput) -> CourtView:
    lock_tenant(scope)
    if data.status == "active":
        require_room(scope.db, scope.tenant_id, "active_courts")
    media.require_ready(scope, {"media_ids": data.media_ids})
    row = Court(
        tenant_id=scope.tenant_id,
        position=_next_position(scope, Court),
        **data.model_dump(exclude={"modality_ids", "media_ids"}),
    )
    with unique_name("courts_name", "Já existe uma quadra com esse nome."):
        scope.db.add(row)
        scope.db.flush()
    _set_modalities(scope, row.id, data.modality_ids)
    _replace_media(scope, CourtMedia, "court_id", row.id, data.media_ids)
    record(scope, "court.created", "court", row.id, {"name": [None, row.name]})
    return get_court(scope, row.id)


def update_court(scope: Scope, court_id: UUID, data: UpdateCourtInput) -> CourtView:
    lock_tenant(scope)
    row, modalities, photos = get_court(scope, court_id)
    check_version(row.version, data.version)
    values = data.values()
    if values.get("status") == "active" and row.status != "active":
        require_room(scope.db, scope.tenant_id, "active_courts")
    before = {"modality_ids": sorted(modalities), "media_ids": photos}
    after = {
        "modality_ids": sorted(values.pop("modality_ids", modalities)),
        "media_ids": values.pop("media_ids", photos),
    }
    related = diff(before, after)
    if "modality_ids" in related:
        _set_modalities(scope, row.id, after["modality_ids"])
    if "media_ids" in related:
        media.require_ready(scope, {"media_ids": after["media_ids"]})
        _replace_media(scope, CourtMedia, "court_id", row.id, after["media_ids"])
    with unique_name("courts_name", "Já existe uma quadra com esse nome."):
        edit(
            scope, row, values, version=data.version, related=related,
            action="court.updated", entity_type="court", entity_id=row.id,
        )  # fmt: skip
    return get_court(scope, row.id)


def _upcoming_reservations(scope: Scope, *, court_id: UUID) -> int:
    found: int = scope.db.execute(
        text(
            "SELECT count(*) FROM reservations WHERE tenant_id = :t AND court_id = :c"
            " AND ends_at > now()"
            " AND status IN ('pending_approval', 'awaiting_payment', 'confirmed')"
        ),
        {"t": scope.tenant_id, "c": court_id},
    ).scalar_one()
    return found


def _has_recurring(scope: Scope, court_id: UUID) -> bool:
    """Horário fixo que ainda vai gerar jogos nesta quadra."""
    found: bool = scope.db.execute(
        text(
            "SELECT EXISTS (SELECT 1 FROM recurring_reservations r"
            " WHERE r.tenant_id = :t AND r.court_id = :c AND r.ended_at IS NULL"
            " AND (r.ends_on IS NULL OR r.generated_until + 7 <= r.ends_on))"
        ),
        {"t": scope.tenant_id, "c": court_id},
    ).scalar_one()
    return found


def archive_court(scope: Scope, court_id: UUID) -> None:
    """Sai das listas e libera o nome e a vaga no plano. O histórico permanece."""
    lock_tenant(scope)
    row = _row(scope, Court, court_id)
    # A trava da quadra segura uma reserva que esteja sendo feita neste instante.
    scope.db.execute(select(Court.id).where(Court.id == row.id).with_for_update(key_share=True))
    if upcoming := _upcoming_reservations(scope, court_id=row.id):
        raise ApiError(
            409, "court_has_reservations",
            f"Esta quadra tem {upcoming} reserva{'s' if upcoming > 1 else ''} pela frente."
            " Mude de quadra ou cancele antes de arquivar.",
        )  # fmt: skip
    if _has_recurring(scope, row.id):
        raise ApiError(
            409, "court_has_recurring",
            "Esta quadra tem horário fixo. Encerre o horário antes de arquivar.",
        )  # fmt: skip
    row.archived_at = datetime.now(UTC)
    row.status = "inactive"
    _replace_media(scope, CourtMedia, "court_id", row.id, [])
    record(scope, "court.archived", "court", row.id, {"name": [row.name, None]})


def reorder_courts(scope: Scope, ids: Sequence[UUID]) -> list[CourtView]:
    _reorder(scope, Court, ids, "court")
    return list_courts(scope)


def court_in_use(column: InstrumentedAttribute[UUID | None]) -> ColumnElement[bool]:
    """Condição para tabelas com court_id opcional: a arena toda ou uma quadra não arquivada."""
    return or_(column.is_(None), column.in_(select(Court.id).where(Court.archived_at.is_(None))))


def require_court(scope: Scope, court_id: UUID | None, field: str = "court_id") -> None:
    """Confere um court_id que veio no corpo da requisição."""
    if court_id and not scope.db.scalar(
        select(Court.id).where(
            Court.tenant_id == scope.tenant_id, Court.id == court_id, Court.archived_at.is_(None)
        )
    ):
        raise invalid(**{field: "Escolha uma quadra desta arena."})


def require_modality(scope: Scope, modality_id: UUID | None) -> None:
    if modality_id and not scope.db.scalar(
        select(TenantModality.id).where(
            TenantModality.tenant_id == scope.tenant_id, TenantModality.id == modality_id
        )
    ):
        raise invalid(modality_id="Escolha uma modalidade desta arena.")


# Catálogos globais ------------------------------------------------------------------------


def catalog_items[T: (ModalityCatalog, FacilityCatalog)](
    db: Session, model: type[T], *, only_active: bool = True
) -> list[T]:
    query = select(model).order_by(model.name)
    return list(db.scalars(query.where(model.is_active) if only_active else query))


def platform_catalog[T: (ModalityCatalog, FacilityCatalog)](model: type[T]) -> list[T]:
    with transaction("platform") as db:
        return catalog_items(db, model, only_active=False)


def create_catalog_item[T: (ModalityCatalog, FacilityCatalog)](
    model: type[T], data: CreateCatalogItemInput, actor_id: UUID
) -> T:
    try:
        with transaction("platform") as db:
            row = model(**data.model_dump())
            db.add(row)
            db.flush()
            audit.record(
                db, "catalog.created", model.__tablename__, actor_kind="platform",
                actor_user_id=actor_id, entity_id=row.id, changes={"key": [None, row.key]},
            )  # fmt: skip
            return row
    except IntegrityError as error:
        message = "Essa chave já existe no catálogo."
        raise ApiError(409, "name_taken", message, fields={"key": message}) from error


def update_catalog_item[T: (ModalityCatalog, FacilityCatalog)](
    model: type[T], item_id: UUID, data: UpdateCatalogItemInput, actor_id: UUID
) -> T:
    """Muda só o catálogo. O que as arenas já copiaram continua como está."""
    with transaction("platform") as db:
        row = db.get(model, item_id, with_for_update=True)
        if row is None:
            raise not_found()
        values = data.model_dump(exclude_none=True)
        changes = diff({key: getattr(row, key) for key in values}, values)
        for key, value in values.items():
            setattr(row, key, value)
        if changes:
            audit.record(
                db, "catalog.updated", model.__tablename__, actor_kind="platform",
                actor_user_id=actor_id, entity_id=row.id, changes=changes,
            )  # fmt: skip
        return row
