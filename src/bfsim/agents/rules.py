"""Hand-written baseline strategies for both sides."""

from __future__ import annotations

from ..state import Action, Kind, Pos, cheb, manhattan
from .base import Policy
from .pathing import astar, danger_map, step_toward

JAM_TRIGGER = 3


class RuleBasedBlue(Policy):
    """Convoy doctrine.

    - UGVs: threat-aware A* to their objective (hub, casualty, or back to start).
    - UAV 0: scouts a few cells ahead of the lead UGV to reveal ambushes / drones.
    - Other UAVs: escort; close on drones threatening the convoy and jam them.
    """

    LOOKAHEAD = 4

    def act(self, obs: dict) -> dict[str, Action]:
        danger = danger_map(obs)
        ugvs = [u for u in obs["units"] if u["kind"] == Kind.UGV]
        uavs = [u for u in obs["units"] if u["kind"] == Kind.UAV]
        acts: dict[str, Action] = {}

        lead_path: list[Pos] = []
        for u in sorted(ugvs, key=lambda u: manhattan(u["pos"], self._goal(u, obs))):
            goal = self._goal(u, obs)
            path = astar(obs, u["pos"], goal, ground=True, danger=danger)
            acts[u["uid"]] = step_toward(u["pos"], path[1]) if len(path) > 1 else Action.STAY
            if not lead_path and len(path) > 1:
                lead_path = path

        enemies = obs["enemies"]
        for i, a in enumerate(uavs):
            threat = self._closest_threat(enemies, ugvs + uavs)
            if threat and cheb(threat["pos"], a["pos"]) <= JAM_TRIGGER and a["fuel"] > 4:
                acts[a["uid"]] = Action.SPECIAL
            elif i > 0 and threat:
                acts[a["uid"]] = step_toward(a["pos"], threat["pos"])
            elif obs["scenario"] == "defense":
                acts[a["uid"]] = step_toward(a["pos"], obs["hub"])  # guard and refuel at the hub
            elif lead_path:
                target = lead_path[min(len(lead_path) - 1, self.LOOKAHEAD)]
                acts[a["uid"]] = step_toward(a["pos"], target)
            else:
                acts[a["uid"]] = Action.STAY
        return acts

    @staticmethod
    def _goal(u: dict, obs: dict) -> Pos:
        if (obs["scenario"] == "rescue" and u["cargo"] == "casualty") or \
                (obs["scenario"] == "defense" and u["cargo"] is None):
            return min(obs["start_zone"], key=lambda p: manhattan(p, u["pos"]))
        return obs["hub"]

    @staticmethod
    def _closest_threat(enemies: list[dict], friends: list[dict]) -> dict | None:
        best, best_d = None, 10**9
        for e in enemies:
            d = min((cheb(e["pos"], f["pos"]) for f in friends), default=10**9)
            if d < best_d:
                best, best_d = e, d
        return best if best_d <= 5 else None


class RuleBasedRed(Policy):
    """Drones hunt the nearest visible blue unit (UGVs preferred); otherwise loiter near the hub."""

    def act(self, obs: dict) -> dict[str, Action]:
        acts: dict[str, Action] = {}
        visible = obs["enemies"]
        for d in obs["units"]:
            if visible:
                tgt = min(visible, key=lambda e: (cheb(e["pos"], d["pos"]) + (2 if e["kind"] == Kind.UAV else 0)))
                if cheb(tgt["pos"], d["pos"]) <= 1:
                    acts[d["uid"]] = Action.STAY  # in strike range
                else:
                    acts[d["uid"]] = step_toward(d["pos"], tgt["pos"])
            elif obs["scenario"] == "defense" or cheb(d["pos"], obs["hub"]) > 4:
                acts[d["uid"]] = step_toward(d["pos"], obs["hub"]) if cheb(d["pos"], obs["hub"]) > 1 else Action.STAY
            else:
                acts[d["uid"]] = Action(int(self.rng.integers(5)))  # patrol
        return acts
