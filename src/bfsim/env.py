"""Multi-agent battlefield environment (two teams, simultaneous discrete actions).

API (PettingZoo-parallel-like, but dependency-free):

    env = BattlefieldEnv(ScenarioConfig(name="supply_run", seed=0))
    obs = env.reset()                       # {"blue": {...}, "red": {...}}
    obs, rewards, done, info = env.step({"blue": {uid: Action}, "red": {uid: Action}})

Rewards are zero-sum: rewards["red"] == -rewards["blue"].
"""

from __future__ import annotations

import numpy as np

from .config import ScenarioConfig
from .scenarios import generate
from .state import (DELTAS, UGV_COST, Action, Kind, Pos, Team, Terrain, Unit, World, cheb)

JAM_RADIUS = 3
JAM_EFFECT = 0.8         # chance a drone inside a jammer's radius is suppressed this step
JAM_KILL_P = 0.15        # chance a suppressed drone loses its link entirely and crashes
HUB_AD_RANGE, HUB_AD_P = 2, 0.3   # hub point air defense: one shot per step
REFUEL_RATE = 4          # fuel/step regained on the hub or in the start zone
DRONE_HIT_P = 0.5
FOREST_CONCEAL = 0.5     # hit chance multiplier for a UGV in forest
HUB_ATTACK_P = 0.6       # one-way attack drones: consumed when they strike the hub
HUB_STRIKE_DMG = 2
WAVE_EVERY = 15          # defense: enemy reinforcement interval (steps)

R_DELIVER, R_UNIT_LOST, R_WIN, R_STEP = 10.0, -3.0, 20.0, -0.01


class BattlefieldEnv:
    def __init__(self, cfg: ScenarioConfig | None = None):
        self.cfg = cfg or ScenarioConfig()
        self.rng = np.random.default_rng(self.cfg.seed)
        self.world: World | None = None
        self.done = False
        self.outcome: str | None = None  # "blue" | "red" | "draw"

    # ------------------------------------------------------------------ API
    def reset(self, seed: int | None = None) -> dict:
        if seed is not None:
            self.rng = np.random.default_rng(seed)
        self.world = generate(self.cfg, self.rng)
        self.done, self.outcome = False, None
        self._update_vision()
        return {"blue": self.observe(Team.BLUE), "red": self.observe(Team.RED)}

    def step(self, actions: dict) -> tuple[dict, dict, bool, dict]:
        assert self.world is not None, "call reset() first"
        assert not self.done, "episode finished; call reset()"
        w = self.world
        w.step += 1
        w.last_shells = []
        events: list[str] = []
        reward = R_STEP

        blue_act = actions.get("blue", {}) or {}
        red_act = actions.get("red", {}) or {}

        # 1. Comms jamming: a jammed unit can't receive new orders; it repeats its last one.
        for u in w.team_units(Team.BLUE):
            u.comms = not self._jammed(u)
            a = Action(blue_act.get(u.uid, Action.STAY)) if u.comms else u.last_action
            self._apply_action(u, a)
        for u in w.team_units(Team.RED):
            self._apply_action(u, Action(red_act.get(u.uid, Action.STAY)))

        if self.cfg.name == "defense" and w.step % WAVE_EVERY == 0:
            self._spawn_wave(events)

        # 2. Threat resolution.
        suppressed = self._suppressed_drones()
        for d in w.team_units(Team.RED):
            if d.uid in suppressed and self.rng.random() < JAM_KILL_P:
                d.alive = False
                events.append(f"{d.uid} lost link and crashed")
        in_ad = [d for d in w.team_units(Team.RED) if cheb(d.pos, w.hub) <= HUB_AD_RANGE]
        if in_ad and self.cfg.name != "rescue" and self.rng.random() < HUB_AD_P:
            d = in_ad[int(self.rng.integers(len(in_ad)))]
            d.alive = False
            events.append(f"hub air defense downed {d.uid}")
        reward += self._drone_attacks(suppressed, events)
        self._artillery(events)
        self._ambushes(events)

        # 3. Casualties, fuel exhaustion.
        for u in w.team_units(Team.BLUE):
            if u.hp <= 0:
                u.alive = False
                events.append(f"{u.uid} destroyed")
            elif u.kind == Kind.UAV and u.fuel <= 0:
                u.alive = False
                events.append(f"{u.uid} out of fuel, crashed")
            if not u.alive:
                reward += R_UNIT_LOST

        # 4. Logistics: refuel at friendly nodes; objectives.
        for u in w.team_units(Team.BLUE):
            if u.pos == w.hub and self.cfg.name != "rescue" or u.pos in w.start_zone:
                u.fuel = min(u.max_fuel, u.fuel + REFUEL_RATE)
        reward += self._objectives(events)
        self._update_vision()

        # 5. Termination.
        win, lose = self._check_end()
        if win or lose or w.step >= self.cfg.constraints.max_steps:
            self.done = True
            if win:
                self.outcome, reward = "blue", reward + R_WIN
            elif lose:
                self.outcome, reward = "red", reward - R_WIN
            else:
                self.outcome = "draw" if self.cfg.name != "defense" else ("blue" if w.hub_hp > 0 else "red")
                if self.outcome == "blue":
                    reward += R_WIN

        obs = {"blue": self.observe(Team.BLUE), "red": self.observe(Team.RED)}
        info = {"events": events, "outcome": self.outcome, **self.stats()}
        return obs, {"blue": reward, "red": -reward}, self.done, info

    def stats(self) -> dict:
        w = self.world
        return {
            "step": w.step, "delivered": w.delivered, "rescued": w.rescued, "hub_hp": w.hub_hp,
            "blue_alive": len(w.team_units(Team.BLUE)),
            "blue_total": len(w.team_units(Team.BLUE, alive_only=False)),
        }

    # ------------------------------------------------------------ observation
    def observe(self, team: Team) -> dict:
        """Team-level observation. Blue is subject to fog of war if enabled."""
        w = self.world
        fog = self.cfg.constraints.fog_of_war
        if team == Team.BLUE:
            known = w.blue_known if fog else np.ones_like(w.blue_known)
            visible = self._visible(Team.BLUE) if fog else np.ones_like(known)
            ambushes = set(w.revealed_ambushes) if fog else set(w.ambushes)
        else:
            known = np.ones_like(w.blue_known)
            visible = self._visible(Team.RED)
            ambushes = set(w.ambushes)
        terrain = np.where(known, w.terrain, -1)
        own = [self._unit_dict(u) for u in w.team_units(team)]
        enemies = [self._unit_dict(u) for u in w.team_units(Team(1 - team))
                   if visible[u.pos[1], u.pos[0]]]
        return {
            "team": team, "step": w.step, "terrain": terrain, "known": known.copy(),
            "visible": visible, "units": own, "enemies": enemies, "hub": w.hub,
            "hub_hp": w.hub_hp, "start_zone": list(w.start_zone),
            "artillery": [(a.center, a.radius) for a in w.artillery],  # pre-mission intel
            "ew_zones": [(z.center, z.radius) for z in w.ew_zones],
            "ambushes": ambushes, "scenario": self.cfg.name,
        }

    @staticmethod
    def _unit_dict(u: Unit) -> dict:
        return {"uid": u.uid, "kind": u.kind, "pos": u.pos, "hp": u.hp, "fuel": u.fuel,
                "cargo": u.cargo, "comms": u.comms, "jamming": u.jamming}

    # --------------------------------------------------------------- internals
    def _jammed(self, u: Unit) -> bool:
        c = self.cfg.constraints
        if c.jamming > 0 and self.rng.random() < c.jamming:
            return True
        return any(cheb(u.pos, z.center) <= z.radius for z in self.world.ew_zones)

    def _apply_action(self, u: Unit, a: Action) -> None:
        w = self.world
        u.jamming = False
        u.last_action = a
        if not u.can_move:
            return
        if a == Action.SPECIAL:
            if u.kind == Kind.UAV and u.fuel >= 2:
                u.jamming = True
                u.fuel -= 2
            return
        dx, dy = DELTAS[a]
        if (dx, dy) == (0, 0):
            return
        np_ = (u.pos[0] + dx, u.pos[1] + dy)
        if not w.in_bounds(np_):
            return
        if u.kind == Kind.UGV:
            cost = UGV_COST[Terrain(w.terrain[np_[1], np_[0]])]
            if cost is None or u.fuel < cost:
                return
        else:
            cost = 1 if u.kind == Kind.UAV else 0
        u.pos = np_
        u.fuel -= cost

    def _spawn_wave(self, events: list[str]) -> None:
        w = self.world
        n = max(1, (self.cfg.n_drones + 1) // 2)
        base = len([u for u in w.units.values() if u.team == Team.RED])
        for i in range(n):
            uid = f"drone{base + i}"
            p = (w.width - 1, int(self.rng.integers(0, w.height)))
            w.units[uid] = Unit(uid, Team.RED, Kind.DRONE, p, hp=1, fuel=10**9)
        events.append(f"enemy wave: {n} drones inbound")

    def _suppressed_drones(self) -> set[str]:
        jammers = [u for u in self.world.team_units(Team.BLUE) if u.jamming]
        return {d.uid for d in self.world.team_units(Team.RED)
                if any(cheb(d.pos, j.pos) <= JAM_RADIUS for j in jammers) and self.rng.random() < JAM_EFFECT}

    def _drone_attacks(self, suppressed: set[str], events: list[str]) -> float:
        w = self.world
        reward = 0.0
        for d in w.team_units(Team.RED):
            if d.uid in suppressed:
                continue
            targets = [u for u in w.team_units(Team.BLUE) if cheb(u.pos, d.pos) <= 1]
            if targets:
                # Drones go for UAVs first: this is how UAVs "distract" them.
                targets.sort(key=lambda u: (u.kind != Kind.UAV, u.hp))
                t = targets[0]
                p = DRONE_HIT_P
                if t.kind == Kind.UGV and w.terrain[t.pos[1], t.pos[0]] == Terrain.FOREST:
                    p *= FOREST_CONCEAL
                if self.rng.random() < p:
                    t.hp -= 1
                    events.append(f"{d.uid} hit {t.uid}")
            elif cheb(d.pos, w.hub) <= 1 and self.cfg.name != "rescue":
                d.alive = False
                if self.rng.random() < HUB_ATTACK_P:
                    w.hub_hp -= HUB_STRIKE_DMG
                    events.append(f"{d.uid} struck the hub")
                else:
                    events.append(f"{d.uid} missed the hub")
        return reward

    def _artillery(self, events: list[str]) -> None:
        w = self.world
        for a in w.artillery:
            if self.rng.random() >= a.fire_prob:
                continue
            ox, oy = self.rng.integers(-a.radius, a.radius + 1, size=2)
            impact = (a.center[0] + int(ox), a.center[1] + int(oy))
            w.last_shells.append(impact)
            for u in w.team_units(Team.BLUE):
                if u.kind == Kind.UGV and cheb(u.pos, impact) <= 1:  # UAVs are airborne
                    u.hp -= 2 if u.pos == impact else 1
                    events.append(f"artillery hit {u.uid}")

    def _ambushes(self, events: list[str]) -> None:
        w = self.world
        for u in w.team_units(Team.BLUE):
            if u.kind == Kind.UGV and u.pos in w.ambushes and u.last_action not in (Action.STAY, Action.SPECIAL):
                dmg = 1 if u.pos in w.revealed_ambushes else 2  # scouting pays off
                u.hp -= dmg
                w.revealed_ambushes.add(u.pos)
                events.append(f"{u.uid} ambushed at {u.pos}")

    def _objectives(self, events: list[str]) -> float:
        w = self.world
        r = 0.0
        for u in w.team_units(Team.BLUE):
            if u.kind != Kind.UGV:
                continue
            if self.cfg.name == "defense" and u.cargo is None and u.pos in w.start_zone:
                u.cargo = "supplies"  # reload for the next run
            if self.cfg.name in ("supply_run", "defense") and u.cargo == "supplies" and u.pos == w.hub:
                u.cargo = None
                w.delivered += 1
                w.hub_hp = min(w.hub_max_hp, w.hub_hp + 2)
                events.append(f"{u.uid} delivered supplies")
                r += R_DELIVER
            elif self.cfg.name == "rescue":
                if u.cargo is None and u.pos == w.hub and w.rescued == 0 and not self._casualty_taken():
                    u.cargo = "casualty"
                    events.append(f"{u.uid} picked up casualty")
                    r += R_DELIVER
                elif u.cargo == "casualty" and u.pos in w.start_zone:
                    u.cargo = None
                    w.rescued += 1
                    events.append(f"{u.uid} evacuated casualty")
                    r += R_DELIVER
        return r

    def _casualty_taken(self) -> bool:
        return any(u.cargo == "casualty" for u in self.world.team_units(Team.BLUE))

    def _check_end(self) -> tuple[bool, bool]:
        w = self.world
        ugvs = [u for u in w.team_units(Team.BLUE) if u.kind == Kind.UGV]
        name = self.cfg.name
        if name == "supply_run":
            needed = max(1, (self.cfg.n_ugv + 1) // 2)  # majority of the convoy must get through
            win = w.delivered >= needed
            lose = not any(u.cargo == "supplies" and u.fuel > 0 for u in ugvs) and not win
        elif name == "rescue":
            win = w.rescued >= 1
            lose = not any(u.fuel > 0 for u in ugvs)
        else:  # defense: survive until max_steps
            win = False
            lose = w.hub_hp <= 0
        return win, lose

    def _visible(self, team: Team) -> np.ndarray:
        w, c = self.world, self.cfg.constraints
        vis = np.zeros((w.height, w.width), dtype=bool)
        for u in w.team_units(team):
            if team == Team.BLUE and not u.comms:
                continue  # jammed units can't report what they see
            r = {Kind.UAV: c.uav_sight, Kind.UGV: c.ugv_sight, Kind.DRONE: c.drone_sight}[u.kind]
            x, y = u.pos
            vis[max(0, y - r):y + r + 1, max(0, x - r):x + r + 1] = True
        return vis

    def _update_vision(self) -> None:
        w = self.world
        vis = self._visible(Team.BLUE)
        w.blue_known |= vis
        # UAVs spot ambushes within sight; UGVs only adjacent ones.
        for u in w.team_units(Team.BLUE):
            if not u.comms:
                continue
            r = self.cfg.constraints.uav_sight if u.kind == Kind.UAV else 1
            w.revealed_ambushes |= {p for p in w.ambushes if cheb(p, u.pos) <= r}


def obs_to_tensor(obs: dict) -> np.ndarray:
    """Stack a team observation into [C, H, W] float32 planes for RL policies.

    Channels: terrain one-hot (5) + unknown, own UAV, own UGV, own UGV w/ cargo,
    enemies, artillery zones, EW zones, revealed ambushes, hub.
    """
    terrain = obs["terrain"]
    h, w = terrain.shape
    planes = [(terrain == t).astype(np.float32) for t in range(len(Terrain))]
    planes.append((terrain == -1).astype(np.float32))
    uav, ugv, cargo, enemy, art, ew, amb, hub = (np.zeros((h, w), np.float32) for _ in range(8))
    for u in obs["units"]:
        x, y = u["pos"]
        (uav if u["kind"] == Kind.UAV else ugv)[y, x] += 1
        if u["cargo"]:
            cargo[y, x] += 1
    for e in obs["enemies"]:
        enemy[e["pos"][1], e["pos"][0]] += 1
    yy, xx = np.mgrid[0:h, 0:w]
    for (cx, cy), r in obs["artillery"]:
        art[np.maximum(abs(xx - cx), abs(yy - cy)) <= r] = 1
    for (cx, cy), r in obs["ew_zones"]:
        ew[np.maximum(abs(xx - cx), abs(yy - cy)) <= r] = 1
    for x, y in obs["ambushes"]:
        amb[y, x] = 1
    hub[obs["hub"][1], obs["hub"][0]] = 1
    return np.stack(planes + [uav, ugv, cargo, enemy, art, ew, amb, hub])

