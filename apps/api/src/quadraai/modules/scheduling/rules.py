"""Regras de reserva e sua herança por quadra: funções puras (PLAN.md, seção 9.7)."""

from collections.abc import Mapping
from typing import Any

type Rules = dict[str, Any]

DEFAULT_RULES: Rules = {
    "min_duration_minutes": 60,
    "max_duration_minutes": 180,
    "duration_step_minutes": 30,
    "start_step_minutes": 60,
    "buffer_minutes": 0,
    "late_tolerance_minutes": 15,
    "min_advance_minutes": 60,
    "max_advance_days": 30,
    "requires_approval": False,
    "approval_timeout_minutes": 720,
    "cancel_until_minutes": 1440,
    "reschedule_until_minutes": 1440,
    "max_reschedules": 1,
    "max_open_per_customer": 3,
}


def effective(default: Mapping[str, Any], override: Mapping[str, Any] | None) -> Rules:
    """Na quadra, nulo significa "usar o padrão da arena". Zero e falso são valores."""
    own = override or {}
    return {key: own[key] if own.get(key) is not None else default[key] for key in DEFAULT_RULES}


def problems(rules: Mapping[str, Any]) -> dict[str, str]:
    """Combinações que não fazem sentido, por campo. Recebe as regras já herdadas."""
    shortest, longest = rules["min_duration_minutes"], rules["max_duration_minutes"]
    if longest < shortest:
        return {"max_duration_minutes": "A duração máxima precisa ser maior ou igual à mínima."}
    if (longest - shortest) % rules["duration_step_minutes"]:
        return {"duration_step_minutes": "Com este incremento, a duração máxima nunca é oferecida."}
    if rules["min_advance_minutes"] >= rules["max_advance_days"] * 1440:
        return {"min_advance_minutes": "A antecedência mínima precisa ser menor que a máxima."}
    return {}
