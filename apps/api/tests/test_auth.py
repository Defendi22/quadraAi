import json
import time
from datetime import timedelta
from typing import Any

import jwt
import pyotp
import pytest
from httpx import Response

from quadraai.core import security
from quadraai.core.config import get_settings

from .world import PASSWORD, World

ORIGIN = {"Origin": "http://app.localhost:8080"}
COOKIE = get_settings().refresh_cookie_name


def login(world: World, email: str, password: str = PASSWORD) -> Response:
    return world.client.post("/api/v1/auth/login", json={"email": email, "password": password})


def refresh(world: World, token: str, headers: dict[str, str] = ORIGIN) -> Response:
    world.client.cookies.clear()
    world.client.cookies.set(COOKIE, token)
    return world.client.post("/api/v1/auth/refresh", headers=headers)


def last_event(world: World, kind: str) -> dict[str, Any]:
    payload = world.scalar(
        "SELECT payload FROM outbox_events WHERE type = :k ORDER BY id DESC LIMIT 1", k=kind
    )
    return payload if isinstance(payload, dict) else json.loads(payload)


def test_login_sets_a_protected_cookie_and_a_short_token(world: World) -> None:
    response = login(world, world.create_user((world.alpha, "admin")))
    assert response.status_code == 200
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "path=/" in cookie
    claims = jwt.decode(response.json()["access_token"], options={"verify_signature": False})
    assert claims.keys() == {"iss", "aud", "iat", "exp", "sub", "sid"}
    assert claims["exp"] - claims["iat"] == 600


def test_wrong_password_and_unknown_email_answer_the_same(world: World) -> None:
    known = login(world, world.create_user((world.alpha, "admin")), "senha-errada-123")
    unknown = login(world, "ninguem@example.com", "senha-errada-123")
    assert known.status_code == unknown.status_code == 401
    strip = lambda r: {k: v for k, v in r.json().items() if k != "request_id"}  # noqa: E731
    assert strip(known) == strip(unknown)


def test_login_is_rate_limited_per_email(world: World) -> None:
    email = world.create_user((world.alpha, "admin"))
    codes = [login(world, email, "senha-errada-123").status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]


def test_login_is_rate_limited_per_address(world: World) -> None:
    """Trocar de e-mail a cada tentativa não escapa do limite."""
    codes = [login(world, f"p{n}@example.com", "senha-errada-123").status_code for n in range(31)]
    assert codes == [401] * 30 + [429]


@pytest.mark.parametrize("tamper", ["expired", "algorithm", "audience", "garbage"])
def test_forged_tokens_are_refused(world: World, tamper: str) -> None:
    email = world.create_user((world.alpha, "admin"))
    good = world.headers(email)["Authorization"].removeprefix("Bearer ")
    claims = jwt.decode(good, options={"verify_signature": False})
    subject = {"sub": claims["sub"], "sid": claims["sid"]}
    token = {
        "expired": lambda: security._encode("access", timedelta(seconds=-1), subject),
        "algorithm": lambda: jwt.encode(claims, "x" * 40, "HS256", {"kid": "k1"}),
        "audience": lambda: security._encode("mfa", timedelta(minutes=5), subject),
        "garbage": lambda: "abc",
    }[tamper]()
    response = world.client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_refresh_rotates_and_reuse_revokes_the_family(world: World) -> None:
    email = world.create_user((world.alpha, "admin"))
    first = login(world, email).cookies[COOKIE]
    second = refresh(world, first).cookies[COOKIE]
    assert second != first

    # Dentro da tolerância, outra aba com o token antigo ainda consegue renovar.
    assert refresh(world, first).status_code == 200

    world.execute(
        "UPDATE auth_sessions SET rotated_at = now() - interval '1 minute'"
        " WHERE refresh_token_hash = :h",
        h=security.hash_token(first),
    )
    assert refresh(world, first).status_code == 401
    assert refresh(world, second).status_code == 401
    assert world.scalar("SELECT count(*) FROM audit_logs WHERE action = 'auth.refresh_reuse'")


@pytest.mark.parametrize(
    "origin", [None, "http://arenaalpha.localhost:8080", "https://mal.example"]
)
def test_refresh_requires_the_dashboard_origin(world: World, origin: str | None) -> None:
    token = login(world, world.create_user((world.alpha, "admin"))).cookies[COOKIE]
    response = refresh(world, token, {"Origin": origin} if origin else {})
    assert response.status_code == 403


def test_logout_invalidates_the_access_token_immediately(world: World) -> None:
    response = login(world, world.create_user((world.alpha, "admin")))
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    assert world.client.get("/api/v1/me", headers=headers).status_code == 200
    assert world.client.post("/api/v1/auth/logout", headers=ORIGIN).status_code == 204
    assert world.client.get("/api/v1/me", headers=headers).status_code == 401


def test_platform_admin_needs_the_second_factor(world: World) -> None:
    first = login(world, world.admin_email)
    assert first.json()["access_token"] is None and COOKIE not in first.cookies
    challenge = first.json()["mfa_challenge"]
    # O desafio não vale como token de acesso.
    assert (
        world.client.get("/api/v1/me", headers={"Authorization": f"Bearer {challenge}"}).status_code
        == 401
    )
    world.execute("UPDATE platform_admins SET totp_last_step = 0")
    body = {"challenge": challenge, "code": pyotp.TOTP(world.totp_secret).at(int(time.time()))}
    assert world.client.post("/api/v1/auth/login/totp", json=body).status_code == 200
    # O mesmo código não serve duas vezes.
    replay = world.client.post("/api/v1/auth/login/totp", json=body)
    assert (replay.status_code, replay.json()["code"]) == (401, "invalid_code")


def test_password_reset_flow(world: World) -> None:
    email = world.create_user((world.alpha, "admin"))
    headers = world.headers(email)
    path = "/api/v1/auth/password"
    before = world.scalar("SELECT count(*) FROM outbox_events")
    assert (
        world.client.post(f"{path}/forgot", json={"email": "ninguem@example.com"}).status_code
        == world.client.post(f"{path}/forgot", json={"email": email}).status_code
        == 202
    )
    assert world.scalar("SELECT count(*) FROM outbox_events") == before + 1

    token = security.decrypt(last_event(world, "email.password_reset")["token_encrypted"])
    weak = world.client.post(f"{path}/reset", json={"token": token, "password": "password123"})
    assert weak.status_code == 422 and "password" in weak.json()["fields"]
    new = {"token": token, "password": "rede-de-volei-nova"}
    assert world.client.post(f"{path}/reset", json=new).status_code == 204
    assert world.client.post(f"{path}/reset", json=new).status_code == 410
    # As sessões abertas caem e só a senha nova entra.
    assert world.client.get("/api/v1/me", headers=headers).status_code == 401
    assert login(world, email).status_code == 401
    assert login(world, email, "rede-de-volei-nova").status_code == 200


def test_disabled_user_cannot_log_in(world: World) -> None:
    email = world.create_user((world.alpha, "admin"))
    headers = world.headers(email)
    world.execute("UPDATE users SET status = 'disabled' WHERE email = :e", e=email)
    assert login(world, email).status_code == 401
    assert world.client.get("/api/v1/me", headers=headers).status_code == 401


def totp(world: World, code: str) -> Response:
    # Como se cada tentativa viesse de outro desafio e de outro endereço: resta o limite por pessoa.
    challenge = security.create_mfa_challenge(
        world.scalar("SELECT id FROM users WHERE email = :e", e=world.admin_email)
    )
    world.execute("DELETE FROM rate_limits WHERE bucket ~ '^totp-(ip|challenge):'")
    return world.client.post("/api/v1/auth/login/totp", json={"challenge": challenge, "code": code})


def test_second_factor_cannot_be_guessed(world: World) -> None:
    right = pyotp.TOTP(world.totp_secret)
    now = int(time.time())
    near = {right.at(now + offset * 30) for offset in range(-3, 4)}
    wrong = next(code for code in ("000000", "111111", "222222", "333333") if code not in near)
    failures = "SELECT count(*) FROM audit_logs WHERE action = 'auth.totp_failed'"
    warnings = "SELECT count(*) FROM outbox_events WHERE type = 'email.totp_failures'"
    before, warned = world.scalar(failures), world.scalar(warnings)
    codes = [totp(world, wrong).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]
    assert world.scalar(failures) == before + 10
    # Um aviso por hora, e não um por erro.
    assert world.scalar(warnings) == warned + 1
    assert last_event(world, "email.totp_failures") == {"to": world.admin_email}
    # Nem o código certo passa enquanto o limite vale.
    assert totp(world, right.at(int(time.time()))).status_code == 429


def test_platform_session_has_an_end_even_in_use(world: World) -> None:
    world.execute("UPDATE platform_admins SET totp_last_step = 0")
    token = totp(world, pyotp.TOTP(world.totp_secret).at(int(time.time()))).cookies[COOKIE]
    token = refresh(world, token).cookies[COOKIE]
    world.execute(
        "UPDATE auth_sessions SET mfa_verified_at = now() - interval '25 hours'"
        " WHERE refresh_token_hash = :h",
        h=security.hash_token(token),
    )
    assert refresh(world, token).status_code == 401


def test_asking_for_a_link_does_not_cancel_the_previous_one(world: World) -> None:
    email = world.create_user((world.alpha, "admin"))
    path = "/api/v1/auth/password"
    links = []
    for _ in range(2):
        world.client.post(f"{path}/forgot", json={"email": email})
        links.append(security.decrypt(last_event(world, "email.password_reset")["token_encrypted"]))
    new = {"password": "rede-de-volei-nova"}
    assert world.client.post(f"{path}/reset", json=new | {"token": links[0]}).status_code == 204
    # Com a senha trocada, nenhum outro link serve.
    assert world.client.post(f"{path}/reset", json=new | {"token": links[1]}).status_code == 410
