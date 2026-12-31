from pydantic import BaseModel, ConfigDict


class Input(BaseModel):
    """Entrada da API. Campo desconhecido, como tenant_id, é recusado."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Output(BaseModel):
    model_config = ConfigDict(from_attributes=True)
