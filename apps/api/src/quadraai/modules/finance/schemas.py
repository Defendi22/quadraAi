from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, StringConstraints, TypeAdapter, ValidationError, model_validator
from pydantic.networks import EmailStr

from quadraai.core.schemas import Input, Output
from quadraai.modules.settings import validators

Method = Literal["pix", "cash", "credit_card", "debit_card"]
PixKeyType = Literal["cpf", "cnpj", "email", "phone", "random"]
_EMAIL: TypeAdapter[str] = TypeAdapter(EmailStr)


def normalize_pix_key(kind: PixKeyType, value: str) -> str:
    """Formato em que o banco registra a chave. Digitar errado manda dinheiro para outra pessoa."""
    if kind in ("cpf", "cnpj"):
        cleaned = validators.document(value)
        if (len(cleaned) == 11) != (kind == "cpf"):
            raise ValueError("A chave não corresponde ao tipo escolhido.")
        return cleaned
    if kind == "phone":
        return validators.phone(value)
    if kind == "email":
        try:
            return _EMAIL.validate_python(value).lower()
        except ValidationError as error:
            raise ValueError("Informe um e-mail válido.") from error
    try:
        return str(UUID(value))
    except ValueError as error:
        raise ValueError("A chave aleatória tem 32 letras e números.") from error


class PaymentMethodInput(Input):
    method: Method
    is_active: bool
    instructions: Annotated[str, StringConstraints(min_length=1, max_length=300)] | None = None


class UpdatePaymentMethodsInput(Input):
    """As quatro formas, na ordem em que aparecem para o cliente."""

    version: Annotated[int, Field(ge=1)]
    methods: Annotated[list[PaymentMethodInput], Field(min_length=4, max_length=4)]

    @model_validator(mode="after")
    def _each_once(self) -> Self:
        if len({item.method for item in self.methods}) != len(self.methods):
            raise ValueError("Cada forma de pagamento aparece uma vez.")
        return self


class PaymentMethodOutput(Output):
    method: Method
    channel: Literal["on_site", "online"]
    is_active: bool
    instructions: str | None


class PaymentMethodsOutput(Output):
    # A mesma versão da política de pagamento: as duas telas alteram o mesmo conjunto.
    version: int
    methods: list[PaymentMethodOutput]


class UpdatePaymentSettingsInput(Input):
    version: Annotated[int, Field(ge=1)]
    policy: Literal["on_site", "deposit", "full"]
    deposit_type: Literal["percent", "fixed"] | None = None
    # Percentual inteiro ou centavos, conforme deposit_type.
    deposit_value: Annotated[int, Field(ge=1, le=10_000_000)] | None = None
    require_payment_to_confirm: bool = False
    payment_timeout_minutes: Annotated[int, Field(ge=5, le=10080)] = 60
    pix_key: Annotated[str, StringConstraints(min_length=1, max_length=120)] | None = None
    pix_key_type: PixKeyType | None = None
    pix_holder_name: Annotated[str, StringConstraints(min_length=2, max_length=120)] | None = None


class PaymentSettingsOutput(Output):
    version: int
    policy: Literal["on_site", "deposit", "full"]
    deposit_type: Literal["percent", "fixed"] | None
    deposit_value: int | None
    require_payment_to_confirm: bool
    payment_timeout_minutes: int
    pix_key: str | None
    pix_key_type: PixKeyType | None
    pix_holder_name: str | None
