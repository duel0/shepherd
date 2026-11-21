"""Team policies. A policy maps a team observation to {unit_id: Action}."""

from __future__ import annotations

from .base import Policy, RandomPolicy
from .rules import RuleBasedBlue, RuleBasedRed

REGISTRY: dict[str, dict[str, type[Policy]]] = {
    "blue": {"rule": RuleBasedBlue, "random": RandomPolicy},
    "red": {"rule": RuleBasedRed, "random": RandomPolicy},
}


def make_policy(team: str, name: str, seed: int | None = None) -> Policy:
    try:
        cls = REGISTRY[team][name]
    except KeyError:
        raise ValueError(f"no {team} policy {name!r}; options: {sorted(REGISTRY[team])}") from None
    return cls(seed=seed)


__all__ = ["Policy", "RandomPolicy", "RuleBasedBlue", "RuleBasedRed", "REGISTRY", "make_policy"]
