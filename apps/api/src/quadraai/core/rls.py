"""Auxiliares de migration para tabelas de tenant (PLAN.md, seções 7.5 e 13.10)."""

TENANT = "(SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid)"
USER = "(SELECT NULLIF(current_setting('app.user_id', true), '')::uuid)"

ALL = "SELECT, INSERT, UPDATE, DELETE"


def protect_tenant_table(table: str, *, api: str = ALL, platform: str | None = None) -> list[str]:
    """Habilita RLS, cria a política de isolamento e concede privilégios.

    api: privilégios de app_api e app_worker.
    platform: privilégios de app_platform, também restritos ao tenant do contexto.
    """
    roles = "app_api, app_worker" + (", app_platform" if platform else "")
    statements = [
        f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY",
        f"CREATE POLICY tenant_isolation ON {table} TO {roles} "
        f"USING (tenant_id = {TENANT}) WITH CHECK (tenant_id = {TENANT})",
        f"GRANT {api} ON {table} TO app_api, app_worker",
    ]
    if platform:
        statements.append(f"GRANT {platform} ON {table} TO app_platform")
    return statements
