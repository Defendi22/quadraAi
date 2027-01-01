from datetime import datetime
from typing import Annotated, ClassVar
from uuid import UUID

from pydantic import AfterValidator, EmailStr, Field, StringConstraints

from quadraai.core.schemas import Input, Output, Patch
from quadraai.modules.settings import validators

PersonName = Annotated[str, Field(min_length=2, max_length=120)]
Phone = Annotated[str, StringConstraints(max_length=30), AfterValidator(validators.phone)]
Email = Annotated[EmailStr, AfterValidator(str.lower)]
Notes = Annotated[str, Field(max_length=1000)]


class CreateCustomerInput(Input):
    name: PersonName
    phone: Phone | None = None
    email: Email | None = None
    notes: Notes | None = None
    marketing_consent: bool = False


class UpdateCustomerInput(Patch):
    clearable: ClassVar = frozenset({"phone", "email", "notes"})

    name: PersonName | None = None
    phone: Phone | None = None
    email: Email | None = None
    notes: Notes | None = None
    marketing_consent: bool | None = None
    is_blocked: bool | None = None


class AnonymizeCustomerInput(Input):
    version: Annotated[int, Field(ge=1)]


class CustomerSummary(Output):
    id: UUID
    name: str
    phone: str | None
    email: str | None
    is_blocked: bool


class CustomerOutput(CustomerSummary):
    notes: str | None
    marketing_consent_at: datetime | None
    anonymized_at: datetime | None
    created_at: datetime
    version: int


class CustomerPage(Output):
    items: list[CustomerSummary]
    next_cursor: UUID | None
