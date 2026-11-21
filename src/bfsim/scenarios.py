"""Procedural scenario generation: supply run, defense, rescue."""

from __future__ import annotations

import numpy as np

from .config import ScenarioConfig
from .state import Artillery, EWZone, Kind, Pos, Team, Terrain, Unit, World, cheb


def generate(cfg: ScenarioConfig, rng: np.random.Generator) -> World:
    w, h = cfg.width, cfg.height
    c = cfg.constraints
    terrain = np.full((h, w), Terrain.OPEN, dtype=np.int8)

    # Forest patches and scattered rubble.
    for _ in range(max(1, w * h // 40)):
        cx, cy, r = rng.integers(0, w), rng.integers(0, h), rng.integers(1, 3)
        for y in range(max(0, cy - r), min(h, cy + r + 1)):
            for x in range(max(0, cx - r), min(w, cx + r + 1)):
                if (x - cx) ** 2 + (y - cy) ** 2 <= r * r and rng.random() < 0.75:
                    terrain[y, x] = Terrain.FOREST
    terrain[rng.random((h, w)) < 0.05] = Terrain.RUBBLE

    # A river cutting the map north-south.
    rx = w // 2 + int(rng.integers(-2, 3))
    for y in range(h):
        terrain[y, rx] = Terrain.WATER
        rx = int(np.clip(rx + rng.integers(-1, 2), w // 3, 2 * w // 3))

    start_y = int(rng.integers(2, h - 2))
    hub: Pos = (w - 2, int(rng.integers(2, h - 2)))
    start_zone = [(x, y) for x in range(2) for y in range(max(0, start_y - 2), min(h, start_y + 3))]
    if cfg.name == "rescue":
        hub = (int(rng.integers(3 * w // 4, w - 1)), int(rng.integers(1, h - 1)))
    elif cfg.name == "defense":  # hub sits west of the river; the threat comes from the east
        hub = (w // 4, int(rng.integers(2, h - 2)))

    # Roads (bridges where they cross water): main supply route plus one alternative.
    road_cells = _carve_road(terrain, (0, start_y), hub, rng)
    alt_y = int(rng.integers(1, h - 1))
    _carve_road(terrain, (0, alt_y), hub, rng)

    # Some water cells away from roads get a ford (bridge) so the map is always crossable.
    for y in rng.choice(h, size=2, replace=False):
        xs = np.where(terrain[y] == Terrain.WATER)[0]
        if len(xs):
            terrain[y, xs[0]] = Terrain.ROAD
    for p in start_zone + [hub]:
        terrain[p[1], p[0]] = Terrain.OPEN if p != hub else Terrain.ROAD

    # Threats concentrate in the middle band of the map.
    mid = lambda: (int(rng.integers(w // 4, 3 * w // 4)), int(rng.integers(1, h - 1)))  # noqa: E731
    artillery = [Artillery(mid(), int(rng.integers(2, 4)), float(rng.uniform(0.25, 0.5)))
                 for _ in range(cfg.n_artillery)]
    ew = [EWZone(mid(), int(rng.integers(2, 4))) for _ in range(cfg.n_ew_zones)] if c.ew_zones else []
    # Ambushes favour the roads (that's where convoys go).
    protected = set(start_zone) | {hub}
    candidates = [p for p in road_cells if w // 4 <= p[0] <= w - 3 and cheb(p, hub) > 1]
    n_road = min(len(candidates), cfg.n_ambush // 2 + 1)
    ambushes: set[Pos] = set()
    if n_road:
        ambushes |= {candidates[i] for i in rng.choice(len(candidates), n_road, replace=False)}
    while len(ambushes) < cfg.n_ambush:
        p = mid()
        if terrain[p[1], p[0]] != Terrain.WATER and p not in protected and cheb(p, hub) > 1:
            ambushes.add(p)

    units: dict[str, Unit] = {}
    for i in range(cfg.n_ugv):
        p = start_zone[i % len(start_zone)]
        cargo = None if cfg.name == "rescue" else "supplies"
        units[f"ugv{i}"] = Unit(f"ugv{i}", Team.BLUE, Kind.UGV, p, hp=3, fuel=c.ugv_fuel, cargo=cargo)
    for i in range(cfg.n_uav):
        p = start_zone[(i + cfg.n_ugv) % len(start_zone)] if cfg.name != "defense" else hub
        units[f"uav{i}"] = Unit(f"uav{i}", Team.BLUE, Kind.UAV, p, hp=2, fuel=c.uav_fuel)
    n_drones = cfg.n_drones + (2 if cfg.name == "defense" else 0)
    for i in range(n_drones):
        x_min = w - 2 if cfg.name == "defense" else w // 2
        p = (int(rng.integers(x_min, w)), int(rng.integers(0, h)))
        units[f"drone{i}"] = Unit(f"drone{i}", Team.RED, Kind.DRONE, p, hp=1, fuel=10**9)

    world = World(terrain=terrain, units=units, hub=hub, start_zone=start_zone,
                  artillery=artillery, ambushes=ambushes, ew_zones=ew)
    if cfg.name == "defense":
        world.hub_hp = world.hub_max_hp = 6
    world.blue_known = np.zeros((h, w), dtype=bool)
    return world


def _carve_road(terrain: np.ndarray, start: Pos, goal: Pos, rng: np.random.Generator) -> list[Pos]:
    """Biased random walk from start to goal, painting ROAD (bridging water)."""
    h, w = terrain.shape
    x, y = start
    cells = []
    while (x, y) != goal:
        terrain[y, x] = Terrain.ROAD
        cells.append((x, y))
        dx, dy = np.sign(goal[0] - x), np.sign(goal[1] - y)
        if dx and (not dy or rng.random() < 0.7):
            x += int(dx)
        elif dy:
            y += int(dy)
        if rng.random() < 0.15:  # wiggle
            y = int(np.clip(y + rng.choice([-1, 1]), 0, h - 1))
    terrain[y, x] = Terrain.ROAD
    cells.append((x, y))
    return cells
