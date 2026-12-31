from typing import Annotated, Any, ClassVar, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)


class Input(BaseModel):
    """Entrada da API. Campo desconhecido, como tenant_id, é recusado."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("*")
    @classmethod
    def _printable(cls, value: object) -> object:
        # O PostgreSQL não guarda o caractere nulo, e os demais só atrapalham quem lê.
        for text in value if isinstance(value, list) else [value]:
            if isinstance(text, str) and any(ord(c) < 32 and c not in "\r\n\t" for c in text):
                raise ValueError("O texto tem caracteres que não são aceitos.")
        return value


class Output(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Patch(Input):
    """Alteração parcial. Só o que foi enviado muda, e só os campos listados aceitam nulo."""

    clearable: ClassVar[frozenset[str]] = frozenset()

    version: Annotated[int, Field(ge=1)]

    @model_validator(mode="after")
    def _no_unexpected_null(self) -> Self:
        for name in self.model_fields_set - self.clearable:
            if getattr(self, name) is None:
                raise ValueError(f"O campo {name} não pode ficar vazio.")
        return self

    def values(self) -> dict[str, Any]:
        return self.model_dump(exclude_unset=True, exclude={"version"})


# O texto é sempre escapado na saída, então < e > são aceitos em nomes e descrições.
Name = Annotated[str, StringConstraints(min_length=2, max_length=60)]
Description = Annotated[str, StringConstraints(max_length=600)]
Icon = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{2,40}$")]
Cents = Annotated[int, Field(ge=0, le=10_000_000)]
