"""Pygame viewer: watch machine-vs-machine, or play human-vs-machine.

Human controls (when commanding a team):
  Tab / click     select unit          Arrows / WASD   order move
  J               order SPECIAL (jam)  .              order STAY
  Enter / Space   end turn             G              toggle god view
  Esc / Q         quit
Units without an explicit order this turn hold position.
"""

from __future__ import annotations

from .agents import Policy
from .env import BattlefieldEnv
from .state import Action, Kind, Team, Terrain, cheb

CELL = 36
PANEL = 280
COLORS = {
    Terrain.OPEN: (196, 190, 160), Terrain.ROAD: (150, 140, 120), Terrain.FOREST: (70, 120, 70),
    Terrain.RUBBLE: (130, 110, 100), Terrain.WATER: (70, 110, 180),
}
FOG = (30, 30, 36)
BLUE, RED, HUB = (60, 140, 255), (230, 60, 60), (250, 200, 40)


def play(env: BattlefieldEnv, blue: Policy | None, red: Policy | None, seed: int | None = None,
         fps: float = 4.0) -> dict:
    """Run one episode in a window. A team whose policy is None is controlled by the human."""
    try:
        import pygame
    except ImportError as e:
        raise SystemExit("pygame not installed: run `uv sync --extra viz`") from e

    pygame.init()
    obs = env.reset(seed)
    w = env.world
    screen = pygame.display.set_mode((w.width * CELL + PANEL, w.height * CELL))
    pygame.display.set_caption(f"bfsim — {env.cfg.name}")
    font = pygame.font.SysFont("menlo,monospace", 14)
    clock = pygame.time.Clock()
    human_team = Team.BLUE if blue is None else Team.RED if red is None else None
    god = human_team is None
    orders: dict[str, Action] = {}
    sel = 0
    log: list[str] = []
    info: dict = env.stats()
    keymap = {
        pygame.K_UP: Action.N, pygame.K_w: Action.N, pygame.K_DOWN: Action.S, pygame.K_s: Action.S,
        pygame.K_RIGHT: Action.E, pygame.K_d: Action.E, pygame.K_LEFT: Action.W, pygame.K_a: Action.W,
        pygame.K_j: Action.SPECIAL, pygame.K_PERIOD: Action.STAY,
    }

    def controllable():
        return env.world.team_units(human_team) if human_team is not None else []

    running = True
    while running:
        end_turn = human_team is None
        for ev in pygame.event.get():
            if ev.type == pygame.QUIT or (ev.type == pygame.KEYDOWN and ev.key in (pygame.K_ESCAPE, pygame.K_q)):
                running = False
            elif ev.type == pygame.KEYDOWN:
                units = controllable()
                if ev.key == pygame.K_TAB and units:
                    sel = (sel + 1) % len(units)
                elif ev.key == pygame.K_g:
                    god = not god
                elif ev.key in (pygame.K_RETURN, pygame.K_SPACE):
                    end_turn = True
                elif ev.key in keymap and units:
                    orders[units[sel % len(units)].uid] = keymap[ev.key]
                    sel = (sel + 1) % len(units)  # auto-advance to the next unit
            elif ev.type == pygame.MOUSEBUTTONDOWN:
                cx, cy = ev.pos[0] // CELL, ev.pos[1] // CELL
                for i, u in enumerate(controllable()):
                    if u.pos == (cx, cy):
                        sel = i

        if running and end_turn and not env.done:
            actions = {
                "blue": blue.act(obs["blue"]) if blue else dict(orders),
                "red": red.act(obs["red"]) if red else dict(orders),
            }
            obs, _, _, info = env.step(actions)
            log = (log + info["events"])[-14:]
            orders.clear()
            if env.done:
                log.append(f"== {info['outcome'].upper()} ==")

        _draw(screen, font, env, god, controllable(), sel, orders, log, pygame)
        pygame.display.flip()
        clock.tick(fps if human_team is None else 30)
    pygame.quit()
    return info


def _draw(screen, font, env, god, units, sel, orders, log, pygame) -> None:
    w = env.world
    fog = env.cfg.constraints.fog_of_war and not god
    screen.fill((20, 20, 24))
    for y in range(w.height):
        for x in range(w.width):
            r = pygame.Rect(x * CELL, y * CELL, CELL - 1, CELL - 1)
            known = not fog or w.blue_known[y, x]
            pygame.draw.rect(screen, COLORS[Terrain(w.terrain[y, x])] if known else FOG, r)
    # Threat overlays.
    overlay = pygame.Surface((w.width * CELL, w.height * CELL), pygame.SRCALPHA)
    for a in w.artillery:
        for y in range(w.height):
            for x in range(w.width):
                if cheb((x, y), a.center) <= a.radius:
                    overlay.fill((255, 80, 0, 40), (x * CELL, y * CELL, CELL, CELL))
    for z in w.ew_zones:
        for y in range(w.height):
            for x in range(w.width):
                if cheb((x, y), z.center) <= z.radius:
                    overlay.fill((180, 0, 255, 35), (x * CELL, y * CELL, CELL, CELL))
    screen.blit(overlay, (0, 0))
    for p in (w.ambushes if not fog else w.revealed_ambushes):
        _text(screen, font, "!", p[0] * CELL + 13, p[1] * CELL + 9, (255, 40, 40))
    for p in w.last_shells:
        pygame.draw.circle(screen, (255, 150, 0), (p[0] * CELL + CELL // 2, p[1] * CELL + CELL // 2), CELL // 2, 3)
    hx, hy = w.hub
    pygame.draw.rect(screen, HUB, (hx * CELL + 4, hy * CELL + 4, CELL - 9, CELL - 9), 3)

    selected = units[sel % len(units)].uid if units else None
    for u in w.units.values():
        if not u.alive:
            continue
        if u.team == Team.RED and fog and not env._visible(Team.BLUE)[u.pos[1], u.pos[0]]:
            continue
        c = BLUE if u.team == Team.BLUE else RED
        cx, cy = u.pos[0] * CELL + CELL // 2, u.pos[1] * CELL + CELL // 2
        if u.kind == Kind.UGV:
            pygame.draw.rect(screen, c, (cx - 11, cy - 11, 22, 22))
        elif u.kind == Kind.UAV:
            pygame.draw.polygon(screen, c, [(cx, cy - 13), (cx - 12, cy + 10), (cx + 12, cy + 10)])
        else:
            pygame.draw.circle(screen, c, (cx, cy), 10)
        if u.jamming:
            pygame.draw.circle(screen, (180, 0, 255), (cx, cy), 3 * CELL, 1)
        if not u.comms:
            _text(screen, font, "x", cx + 8, cy - 18, (255, 255, 255))
        if u.uid == selected:
            pygame.draw.rect(screen, (255, 255, 255), (u.pos[0] * CELL, u.pos[1] * CELL, CELL, CELL), 2)

    # Side panel.
    x0, y = w.width * CELL + 10, 10
    lines = [f"{env.cfg.name}  step {w.step}/{env.cfg.constraints.max_steps}",
             f"hub hp {w.hub_hp}/{w.hub_max_hp}", f"delivered {w.delivered}  rescued {w.rescued}",
             f"fog {'on' if env.cfg.constraints.fog_of_war else 'off'}  jam {env.cfg.constraints.jamming:.2f}", ""]
    for u in w.team_units(Team.BLUE, alive_only=False):
        mark = ">" if u.uid == selected else " "
        state = "KIA" if not u.alive else f"hp{u.hp} f{u.fuel}"
        order = orders.get(u.uid)
        lines.append(f"{mark}{u.uid:6} {state:10} {order.name if order is not None else ''}")
    lines += ["", *log]
    for line in lines:
        _text(screen, font, line, x0, y, (230, 230, 230))
        y += 18


def _text(screen, font, s, x, y, color) -> None:
    screen.blit(font.render(s, True, color), (x, y))
