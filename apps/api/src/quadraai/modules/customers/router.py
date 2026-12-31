from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from quadraai.modules.customers import service
from quadraai.modules.customers.schemas import (
    AnonymizeCustomerInput,
    CreateCustomerInput,
    CustomerOutput,
    CustomerPage,
    CustomerSummary,
    UpdateCustomerInput,
)
from quadraai.modules.identity.dependencies import TenantContext, require

router = APIRouter(prefix="/api/v1/tenants/{tenant_id}/customers", tags=["clientes"])

Reader = Annotated[TenantContext, Depends(require("customers.read"))]
Writer = Annotated[TenantContext, Depends(require("customers.write"))]


@router.get("")
def list_customers(
    ctx: Reader,
    search: Annotated[str, Query(max_length=120)] = "",
    blocked: bool | None = None,
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> CustomerPage:
    """Clientes em ordem alfabética, sem os anonimizados. Busca por nome, telefone ou e-mail."""
    items = service.list_customers(
        ctx.scope, search=search, blocked=blocked, cursor=cursor, limit=limit
    )
    return CustomerPage(
        items=[CustomerSummary.model_validate(item) for item in items],
        next_cursor=items[-1].id if len(items) == limit else None,
    )


@router.post("", status_code=201)
def create_customer(body: CreateCustomerInput, ctx: Writer) -> CustomerOutput:
    """Cadastra um cliente. O telefone não se repete na mesma arena."""
    return CustomerOutput.model_validate(service.create_customer(ctx.scope, body))


@router.get("/{customer_id}")
def get_customer(customer_id: UUID, ctx: Reader) -> CustomerOutput:
    """Dados de um cliente."""
    return CustomerOutput.model_validate(service.get_customer(ctx.scope, customer_id))


@router.patch("/{customer_id}")
def update_customer(customer_id: UUID, body: UpdateCustomerInput, ctx: Writer) -> CustomerOutput:
    """Altera só os campos enviados."""
    return CustomerOutput.model_validate(service.update_customer(ctx.scope, customer_id, body))


@router.post("/{customer_id}/anonymize")
def anonymize_customer(
    customer_id: UUID, body: AnonymizeCustomerInput, ctx: Writer
) -> CustomerOutput:
    """Apaga os dados pessoais do cliente. Não dá para desfazer."""
    return CustomerOutput.model_validate(
        service.anonymize_customer(ctx.scope, customer_id, body.version)
    )
