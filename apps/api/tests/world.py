"""Cenário dos testes: duas arenas, pessoas com vínculos variados e um Super Admin."""

from __future__ import annotations

import itertools
import time
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid7

import pyotp
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from quadraai.cli import _create_platform_admin
from quadraai.core import security

PASSWORD = "arquibancada-azul"
_PASSWORD_HASH = security.hash_password(PASSWORD)
_counter = itertools.count(1)


@dataclass
class Arena:
    id: UUID
    slug: str
    roles: dict[str, UUID]


@dataclass
class World:
    engine: Engine
    client: TestClient
    admin_email: str
    totp_secret: str
    admin_headers: dict[str, str] = field(default_factory=dict)
    arenas: dict[str, Arena] = field(default_factory=dict)
    _tokens: dict[str, str] = field(default_factory=dict)

    @property
    def alpha(self) -> Arena:
        return self.arenas["alpha"]

    @property
    def beta(self) -> Arena:
        return self.arenas["beta"]

    def scalar(self, sql: str, **params: Any) -> Any:
        with self.engine.begin() as db:
            return db.execute(text(sql), params).scalar()

    def execute(self, sql: str, **params: Any) -> None:
        with self.engine.begin() as db:
            db.execute(text(sql), params)

    def plan_id(self, code: str = "profissional") -> str:
        return str(self.scalar("SELECT id FROM plans WHERE code = :code", code=code))

    def create_arena(self, name: str, slug: str | None = None) -> Arena:
        slug = slug or f"arena-{next(_counter)}"
        response = self.client.post(
            "/api/platform/tenants",
            headers=self.admin_headers,
            json={
                "name": name,
                "slug": slug,
                "plan_id": self.plan_id(),
                "owner_email": f"convite@{slug}.example.com",
            },
        )
        assert response.status_code == 201, response.text
        tenant_id = UUID(response.json()["id"])
        with self.engine.begin() as db:
            rows = db.execute(
                text("SELECT key, id FROM roles WHERE tenant_id = :id"), {"id": tenant_id}
            )
            return Arena(tenant_id, slug, {row.key: row.id for row in rows})

    def create_user(self, *links: tuple[Arena, str], name: str = "Pessoa Teste") -> str:
        """Cria a pessoa com os vínculos informados e devolve o e-mail."""
        email = f"pessoa{next(_counter)}@example.com"
        user_id = uuid7()
        self.execute(
            "INSERT INTO users (id, email, name, password_hash) VALUES (:id, :email, :name, :hash)",
            id=user_id,
            email=email,
            name=name,
            hash=_PASSWORD_HASH,
        )
        for arena, role in links:
            self.execute(
                "INSERT INTO tenant_users (tenant_id, user_id, role_id) VALUES (:t, :u, :r)",
                t=arena.id,
                u=user_id,
                r=arena.roles[role],
            )
        return email

    def staff_id(self, arena: Arena, email: str) -> UUID:
        found: UUID = self.scalar(
            "SELECT m.id FROM tenant_users m JOIN users u ON u.id = m.user_id"
            " WHERE m.tenant_id = :t AND u.email = :e",
            t=arena.id,
            e=email,
        )
        return found

    def headers(self, email: str) -> dict[str, str]:
        if email not in self._tokens:
            response = self.client.post(
                "/api/v1/auth/login", json={"email": email, "password": PASSWORD}
            )
            assert response.status_code == 200, response.text
            self._tokens[email] = response.json()["access_token"]
            self.client.cookies.clear()
        return {"Authorization": f"Bearer {self._tokens[email]}"}

    def login_admin(self) -> dict[str, str]:
        self.execute("UPDATE platform_admins SET totp_last_step = 0")
        first = self.client.post(
            "/api/v1/auth/login", json={"email": self.admin_email, "password": PASSWORD}
        )
        assert first.json()["access_token"] is None
        second = self.client.post(
            "/api/v1/auth/login/totp",
            json={
                "challenge": first.json()["mfa_challenge"],
                "code": pyotp.TOTP(self.totp_secret).at(int(time.time())),
            },
        )
        assert second.status_code == 200, second.text
        self.client.cookies.clear()
        return {"Authorization": f"Bearer {second.json()['access_token']}"}


def build_world(engine: Engine, client: TestClient) -> World:
    email = "super@example.com"
    secret = _create_platform_admin(email, "Super", PASSWORD, None)
    world = World(engine, client, email, secret)
    world.admin_headers = world.login_admin()
    world.arenas["alpha"] = world.create_arena("Arena Alpha", "arenaalpha")
    world.arenas["beta"] = world.create_arena("Arena Beta", "arenabeta")
    return world
