"""Terminal renderer (always available, no extra deps)."""

from __future__ import annotations

from .state import Kind, Team, Terrain, World

TERRAIN_CH = {Terrain.OPEN: ".", Terrain.ROAD: "=", Terrain.FOREST: "♣", Terrain.RUBBLE: ":", Terrain.WATER: "~"}
UNIT_CH = {Kind.UAV: "A", Kind.UGV: "G", Kind.DRONE: "D"}


def render(world: World, fog: bool = True, god_view: bool = False) -> str:
    rows = []
    for y in range(world.height):
        row = []
        for x in range(world.width):
            known = god_view or not fog or world.blue_known[y, x]
            row.append(TERRAIN_CH[Terrain(world.terrain[y, x])] if known else " ")
        rows.append(row)
    for p in world.revealed_ambushes | (world.ambushes if god_view else set()):
        rows[p[1]][p[0]] = "!"
    for p in world.last_shells:
        if world.in_bounds(p):
            rows[p[1]][p[0]] = "*"
    hx, hy = world.hub
    rows[hy][hx] = "H"
    for u in world.units.values():
        if not u.alive:
            continue
        if u.team == Team.RED and not god_view and fog and not world.blue_known[u.pos[1], u.pos[0]]:
            continue
        rows[u.pos[1]][u.pos[0]] = UNIT_CH[u.kind]
    border = "+" + "-" * world.width + "+"
    status = (f"step {world.step}  hub {world.hub_hp}/{world.hub_max_hp}  delivered {world.delivered}"
              f"  rescued {world.rescued}")
    return "\n".join([border, *("|" + "".join(r) + "|" for r in rows), border, status])
