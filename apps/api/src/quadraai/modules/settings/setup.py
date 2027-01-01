"""Checklist inicial: o que a arena precisa configurar antes de publicar (PLAN.md, seção 10.4)."""

from collections.abc import Mapping, Set
from dataclasses import dataclass
from typing import Literal

SetupKey = Literal["contact", "modality", "court", "hours", "price", "branding", "publish"]


@dataclass(frozen=True)
class SetupStep:
    key: SetupKey
    done: bool


# Em ordem: cada passo depende dos anteriores. Passo, permissão da tela dele e fato que o conclui.
_STEPS: tuple[tuple[SetupKey, str, str], ...] = (
    ("contact", "settings.manage", "contact_and_city"),
    ("modality", "catalog.manage", "active_modality"),
    ("court", "courts.manage", "court_with_modality"),
    ("hours", "settings.manage", "arena_hours"),
    ("price", "courts.manage", "court_with_price"),
    ("branding", "landing.manage", "own_branding"),
    ("publish", "landing.manage", "published"),
)


def steps(facts: Mapping[str, bool], permissions: Set[str]) -> list[SetupStep]:
    """Só os passos que a pessoa pode fazer."""
    return [
        SetupStep(key, facts[fact]) for key, permission, fact in _STEPS if permission in permissions
    ]
