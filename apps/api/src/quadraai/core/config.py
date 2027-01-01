"""Configuração lida do ambiente. Nenhum segredo tem valor padrão."""

import base64
import json
import secrets
from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, computed_field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="QUADRAAI_", extra="ignore")

    env: Literal["development", "test", "staging", "production"] = "development"
    # Versão implantada. Entra no ETag da página pública: um deploy pode mudar o formato dela.
    release: str = Field(default_factory=lambda: secrets.token_hex(4))

    # Cada superfície usa um papel próprio do PostgreSQL (PLAN.md, seção 7.5).
    api_database_url: SecretStr
    worker_database_url: SecretStr
    platform_database_url: SecretStr
    db_pool_size: int = 10
    db_statement_timeout_ms: int = 10_000
    # Porta interna das métricas, na API e no worker. Nunca a publique nem a ligue ao Nginx.
    # Zero desliga.
    metrics_port: int = 9464

    # Endereços públicos.
    base_domain: str = "localhost"
    dashboard_url: str = "http://app.localhost:8080"
    tenant_url_template: str = "http://{hostname}:8080"

    # Domínios próprios (PLAN.md, seção 8.2). O IP reservado é o que as arenas gravam no DNS delas.
    custom_domain_ip: str
    # Servidores de DNS, como "1.1.1.1,8.8.8.8". Vazio usa os do sistema.
    dns_servers: str = ""
    # Onde o worker confere o certificado que os visitantes recebem.
    edge_tls_address: str = "nginx:8443"
    # Só o ambiente local, com uma autoridade de testes, desliga.
    edge_tls_verify: bool = True

    # Sessão.
    jwt_private_key_b64: SecretStr
    jwt_kid: str = "k1"
    jwt_previous_public_keys: str = "{}"
    access_token_seconds: int = 600
    refresh_idle_days: int = 30
    # Logins por endereço de rede a cada 5 minutos. Só os roteiros de navegador aumentam.
    login_ip_limit: int = Field(default=30, ge=1)
    platform_refresh_idle_hours: int = 12
    # Usando sem parar ou não, depois disto o Super Admin informa o código de novo.
    platform_session_hours: int = 24
    cookie_secure: bool = True

    # Chaves Fernet separadas por vírgula. A primeira cifra e as demais só decifram.
    data_encryption_keys: SecretStr

    # E-mail.
    smtp_host: str = "mail"
    smtp_port: int = 1025
    smtp_user: str | None = None
    smtp_password: SecretStr | None = None
    smtp_starttls: bool = False
    mail_from: str = "QuadraAI <nao-responda@localhost>"

    # Armazenamento compatível com S3. O bucket de envios é privado, e o de mídia é público.
    s3_endpoint_url: str = "http://storage:7070"
    # Endereço que o navegador alcança. Entra na assinatura da URL de envio.
    s3_public_endpoint_url: str = "http://media.localhost:8080"
    s3_region: str = "us-east-1"
    s3_access_key: SecretStr
    s3_secret_key: SecretStr
    s3_uploads_bucket: str = "quadraai-uploads"
    s3_media_bucket: str = "quadraai-media"
    media_public_url: str = "http://media.localhost:8080/quadraai-media"

    invitation_days: int = 7
    password_reset_minutes: int = 60

    docs_enabled: bool = Field(default=False)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def refresh_cookie_name(self) -> str:
        # O prefixo __Host- exige Secure, então só vale com HTTPS.
        return "__Host-quadraai_rt" if self.cookie_secure else "quadraai_rt"

    @property
    def custom_domain_target(self) -> str:
        """Destino do CNAME. A infraestrutura por trás pode mudar sem que as arenas mexam no DNS."""
        return f"dominios.{self.base_domain}"

    def jwt_private_key_pem(self) -> bytes:
        return base64.b64decode(self.jwt_private_key_b64.get_secret_value())

    def jwt_previous_keys(self) -> dict[str, bytes]:
        """Chaves públicas antigas, ainda aceitas durante uma rotação: {kid: pem em base64}."""
        raw: dict[str, str] = json.loads(self.jwt_previous_public_keys)
        return {kid: base64.b64decode(value) for kid, value in raw.items()}

    def tenant_url(self, hostname: str) -> str:
        return self.tenant_url_template.format(hostname=hostname)


@lru_cache
def get_settings() -> Settings:
    return Settings()
