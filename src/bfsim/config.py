"""Scenario and constraint configuration (loadable from TOML)."""

from __future__ import annotations

import tomllib
from dataclasses import dataclass, field, fields
from pathlib import Path

SCENARIOS = ("supply_run", "defense", "rescue")


@dataclass
class Constraints:
    """Operator-tunable constraints used to test how well strategies adapt."""

    uav_fuel: int = 80          # fuel units; 1 per move, 2 per jam
    ugv_fuel: int = 120         # fuel units; terrain-dependent cost per move
    fog_of_war: bool = True     # blue only sees what its units have observed
    jamming: float = 0.0        # per-step chance a blue unit loses its comms link
    ew_zones: bool = True       # enemy electronic-warfare zones jam units inside them
    uav_sight: int = 4
    ugv_sight: int = 2
    drone_sight: int = 4
    max_steps: int = 200


@dataclass
class ScenarioConfig:
    name: str = "supply_run"
    width: int = 24
    height: int = 16
    n_uav: int = 2
    n_ugv: int = 3
    n_drones: int = 3
    n_artillery: int = 2
    n_ambush: int = 4
    n_ew_zones: int = 1
    seed: int | None = None
    constraints: Constraints = field(default_factory=Constraints)

    def __post_init__(self) -> None:
        if self.name not in SCENARIOS:
            raise ValueError(f"unknown scenario {self.name!r}; choose from {SCENARIOS}")

    @classmethod
    def from_dict(cls, d: dict) -> "ScenarioConfig":
        d = dict(d)
        c = Constraints(**_known(Constraints, d.pop("constraints", {})))
        return cls(**_known(cls, d), constraints=c)

    @classmethod
    def from_toml(cls, path: str | Path) -> "ScenarioConfig":
        with open(path, "rb") as f:
            return cls.from_dict(tomllib.load(f))


def _known(dc, d: dict) -> dict:
    names = {f.name for f in fields(dc)} - {"constraints"}
    unknown = set(d) - names
    if unknown:
        raise ValueError(f"unknown {dc.__name__} keys: {sorted(unknown)}")
    return d
