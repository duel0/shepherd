"""A* over the (possibly fogged) team map with threat-aware costs."""

from __future__ import annotations

import heapq

import numpy as np

from ..state import DELTAS, UGV_COST, Action, Pos, Terrain

UNKNOWN_COST = 1.5


def danger_map(obs: dict, enemy_radius: int = 1) -> np.ndarray:
    """Extra traversal cost per cell from known threats."""
    h, w = obs["terrain"].shape
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.zeros((h, w), dtype=np.float32)
    for (cx, cy), r in obs["artillery"]:
        d[np.maximum(abs(xx - cx), abs(yy - cy)) <= r] += 4.0
    for (cx, cy), r in obs["ew_zones"]:
        d[np.maximum(abs(xx - cx), abs(yy - cy)) <= r] += 1.5
    for x, y in obs["ambushes"]:
        d[y, x] += 10.0
    for e in obs["enemies"]:
        ex, ey = e["pos"]
        d[np.maximum(abs(xx - ex), abs(yy - ey)) <= enemy_radius] += 3.0
    return d


def astar(obs: dict, start: Pos, goal: Pos, ground: bool, danger: np.ndarray | None = None) -> list[Pos]:
    """Return path [start, ..., goal] or [] if unreachable."""
    terrain = obs["terrain"]
    h, w = terrain.shape
    if danger is None:
        danger = np.zeros((h, w), dtype=np.float32)

    def cost(p: Pos) -> float | None:
        t = int(terrain[p[1], p[0]])
        if not ground:
            base = 1.0
        elif t == -1:
            base = UNKNOWN_COST
        else:
            c = UGV_COST[Terrain(t)]
            if c is None:
                return None
            base = float(c)
        return base + float(danger[p[1], p[0]])

    def hfn(p: Pos) -> float:
        return abs(p[0] - goal[0]) + abs(p[1] - goal[1])

    open_ = [(hfn(start), 0.0, start)]
    came: dict[Pos, Pos] = {}
    g = {start: 0.0}
    while open_:
        _, gc, cur = heapq.heappop(open_)
        if cur == goal:
            path = [cur]
            while cur in came:
                cur = came[cur]
                path.append(cur)
            return path[::-1]
        if gc > g.get(cur, float("inf")):
            continue
        for dx, dy in ((0, -1), (0, 1), (1, 0), (-1, 0)):
            nxt = (cur[0] + dx, cur[1] + dy)
            if not (0 <= nxt[0] < w and 0 <= nxt[1] < h):
                continue
            c = cost(nxt)
            if c is None:
                continue
            ng = gc + c
            if ng < g.get(nxt, float("inf")):
                g[nxt], came[nxt] = ng, cur
                heapq.heappush(open_, (ng + hfn(nxt), ng, nxt))
    return []


def step_toward(a: Pos, b: Pos) -> Action:
    """Action moving one cell from a to adjacent/target b (greedy if not adjacent)."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    if dx == 0 and dy == 0:
        return Action.STAY
    if abs(dx) >= abs(dy):
        return Action.E if dx > 0 else Action.W
    return Action.S if dy > 0 else Action.N


def action_for_delta(dx: int, dy: int) -> Action:
    for a, d in DELTAS.items():
        if d == (dx, dy) and a != Action.SPECIAL:
            return a
    return Action.STAY
