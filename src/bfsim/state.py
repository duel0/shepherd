"""Core world-state types: terrain, units, threats, actions."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum

import numpy as np

Pos = tuple[int, int]  # (x, y); arrays are indexed [y, x]


class Terrain(IntEnum):
    OPEN = 0
    ROAD = 1
    FOREST = 2   # slow for UGVs, but conceals them from drones
    RUBBLE = 3   # very slow for UGVs
    WATER = 4    # impassable for UGVs


# Fuel cost for a UGV to enter a cell; None = impassable. UAVs always pay 1.
UGV_COST: dict[Terrain, int | None] = {
    Terrain.OPEN: 1, Terrain.ROAD: 1, Terrain.FOREST: 2, Terrain.RUBBLE: 3, Terrain.WATER: None,
}


class Team(IntEnum):
    BLUE = 0  # our UAV/UGV fleet
    RED = 1   # enemy drones (artillery/ambush/EW are static environment threats)


class Kind(IntEnum):
    UAV = 0
    UGV = 1
    DRONE = 2


class Action(IntEnum):
    STAY = 0
    N = 1
    S = 2
    E = 3
    W = 4
    SPECIAL = 5  # UAV: jam nearby enemy drones this step. Others: no-op.


DELTAS: dict[Action, Pos] = {
    Action.STAY: (0, 0), Action.N: (0, -1), Action.S: (0, 1),
    Action.E: (1, 0), Action.W: (-1, 0), Action.SPECIAL: (0, 0),
}
N_ACTIONS = len(Action)


@dataclass
class Unit:
    uid: str
    team: Team
    kind: Kind
    pos: Pos
    hp: int
    fuel: int
    max_fuel: int = 0             # 0 = set to initial fuel
    alive: bool = True
    cargo: str | None = None      # "supplies" | "casualty" | None
    jamming: bool = False         # UAV is actively jamming this step
    comms: bool = True            # False when the link is jammed this step
    last_action: Action = Action.STAY

    def __post_init__(self) -> None:
        self.max_fuel = self.max_fuel or self.fuel

    @property
    def can_move(self) -> bool:
        return self.alive and self.fuel > 0


@dataclass
class Artillery:
    center: Pos
    radius: int
    fire_prob: float  # chance per step that the battery fires somewhere in its zone


@dataclass
class EWZone:
    center: Pos
    radius: int


@dataclass
class World:
    terrain: np.ndarray                    # [H, W] of Terrain
    units: dict[str, Unit]
    hub: Pos                               # logistics hub (supply/defense) or casualty (rescue)
    start_zone: list[Pos]
    artillery: list[Artillery]
    ambushes: set[Pos]
    ew_zones: list[EWZone]
    hub_hp: int = 10
    hub_max_hp: int = 10
    step: int = 0
    delivered: int = 0
    rescued: int = 0
    blue_known: np.ndarray | None = None   # [H, W] bool: cells blue has ever observed
    revealed_ambushes: set[Pos] = field(default_factory=set)
    last_shells: list[Pos] = field(default_factory=list)  # impact points this step (for rendering)

    @property
    def height(self) -> int:
        return self.terrain.shape[0]

    @property
    def width(self) -> int:
        return self.terrain.shape[1]

    def in_bounds(self, p: Pos) -> bool:
        return 0 <= p[0] < self.width and 0 <= p[1] < self.height

    def team_units(self, team: Team, alive_only: bool = True) -> list[Unit]:
        return [u for u in self.units.values() if u.team == team and (u.alive or not alive_only)]


def cheb(a: Pos, b: Pos) -> int:
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]))


def manhattan(a: Pos, b: Pos) -> int:
    return abs(a[0] - b[0]) + abs(a[1] - b[1])
