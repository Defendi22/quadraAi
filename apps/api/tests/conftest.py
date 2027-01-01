"""Testes contra PostgreSQL real. A aplicação se conecta com app_api, nunca com o dono."""

import os
import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
# Cada processo do pytest-xdist usa um banco próprio.
TEST_DATABASE = f"quadraai_test_{os.environ.get('PYTEST_XDIST_WORKER', 'main')}"


def _env_file() -> dict[str, str]:
    path = ROOT / ".env"
    if not path.exists():
        return {}
    return dict(re.findall(r"^([A-Z0-9_]+)=(.*)$", path.read_text("utf-8"), re.M))


def _configure() -> None:
    values = _env_file() | os.environ
    host = f"{values.get('DB_HOST', '127.0.0.1')}:{values.get('DB_PORT', '55432')}"

    storage = f"http://127.0.0.1:{values.get('STORAGE_PORT', '7070')}"

    def url(role: str, password_key: str, database: str = TEST_DATABASE) -> str:
        return f"postgresql+psycopg://{role}:{values[password_key]}@{host}/{database}"

    os.environ.update(
        QUADRAAI_ENV="test",
        QUADRAAI_ADMIN_DATABASE_URL=url("postgres", "POSTGRES_PASSWORD", "postgres"),
        QUADRAAI_OWNER_DATABASE_URL=url("app_owner", "DB_OWNER_PASSWORD"),
        QUADRAAI_API_DATABASE_URL=url("app_api", "DB_API_PASSWORD"),
        QUADRAAI_WORKER_DATABASE_URL=url("app_worker", "DB_WORKER_PASSWORD"),
        QUADRAAI_PLATFORM_DATABASE_URL=url("app_platform", "DB_PLATFORM_PASSWORD"),
        QUADRAAI_JWT_PRIVATE_KEY_B64=values["JWT_PRIVATE_KEY_B64"],
        QUADRAAI_DATA_ENCRYPTION_KEYS=values["DATA_ENCRYPTION_KEYS"],
        QUADRAAI_BASE_DOMAIN="localhost",
        QUADRAAI_CUSTOM_DOMAIN_IP="203.0.113.10",
        QUADRAAI_DASHBOARD_URL="http://app.localhost:8080",
        QUADRAAI_S3_ENDPOINT_URL=storage,
        QUADRAAI_S3_PUBLIC_ENDPOINT_URL=storage,
        QUADRAAI_S3_ACCESS_KEY=values["S3_ACCESS_KEY"],
        QUADRAAI_S3_SECRET_KEY=values["S3_SECRET_KEY"],
        QUADRAAI_S3_UPLOADS_BUCKET="quadraai-test-uploads",
        QUADRAAI_S3_MEDIA_BUCKET="quadraai-test-media",
        QUADRAAI_MEDIA_PUBLIC_URL=f"{storage}/quadraai-test-media",
        QUADRAAI_COOKIE_SECURE="false",
        QUADRAAI_DOCS_ENABLED="true",
        # Vários processos do pytest disputariam a porta.
        QUADRAAI_METRICS_PORT="0",
    )


_configure()

import psycopg  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import Engine, create_engine, make_url, text  # noqa: E402

from quadraai.core.bootstrap import bootstrap_database  # noqa: E402
from quadraai.core.storage import bootstrap_buckets  # noqa: E402
from quadraai.main import create_app  # noqa: E402

from .world import World, build_world  # noqa: E402


@pytest.fixture(scope="session")
def owner_engine() -> Iterator[Engine]:
    """Banco recriado do zero: toda execução também testa as migrations."""
    admin = make_url(os.environ["QUADRAAI_ADMIN_DATABASE_URL"]).set(drivername="postgresql")
    with psycopg.connect(admin.render_as_string(hide_password=False), autocommit=True) as db:
        db.execute(f"DROP DATABASE IF EXISTS {TEST_DATABASE} WITH (FORCE)")
    bootstrap_database()
    bootstrap_buckets()
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=Path(__file__).resolve().parents[1],
        check=True,
    )
    engine = create_engine(os.environ["QUADRAAI_OWNER_DATABASE_URL"])
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def client(owner_engine: Engine) -> Iterator[TestClient]:
    with TestClient(create_app(), base_url="http://app.localhost:8080") as test_client:
        yield test_client


@pytest.fixture(scope="session")
def _base_world(owner_engine: Engine, client: TestClient) -> World:
    return build_world(owner_engine, client)


@pytest.fixture
def world(_base_world: World, client: TestClient, owner_engine: Engine) -> World:
    """Arenas Alpha e Beta, compartilhadas. Testes que alteram dados criam os próprios."""
    client.cookies.clear()
    with owner_engine.begin() as db:
        db.execute(text("DELETE FROM rate_limits"))
    return _base_world
