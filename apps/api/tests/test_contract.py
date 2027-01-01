"""O contrato publicado descreve o que a API faz."""

from quadraai.main import create_app
from quadraai.modules.identity.permissions import ALL_PERMISSIONS


def test_every_operation_is_documented() -> None:
    spec = create_app().openapi()
    operations = [
        (path, operation) for path, methods in spec["paths"].items()
        for operation in methods.values()
    ]  # fmt: skip
    assert len(operations) > 100
    for path, operation in operations:
        # Sem descrição na rota, o resumo seria o nome da função.
        assert operation["summary"].endswith("."), operation["operationId"]
        assert "application/problem+json" in operation["responses"]["4XX"]["content"], path
        assert "422" not in operation["responses"], path


def test_permissions_are_part_of_the_contract() -> None:
    paths = create_app().openapi()["paths"]
    base = "/api/v1/tenants/{tenant_id}"
    assert paths[f"{base}/settings"]["put"]["description"] == "Permissão: settings.manage."
    assert paths[f"{base}/roles"]["post"]["description"].endswith("Módulo: staff.")
    for path, methods in paths.items():
        for operation in methods.values():
            # Abertas a toda a equipe: a resposta já depende da função de quem pede.
            if path.startswith(base) and operation["operationId"] not in ("context", "list_setup"):
                named = operation["description"].split("Permissão: ")[1].split(".  ")[0]
                assert any(key in named for key in ALL_PERMISSIONS), path
