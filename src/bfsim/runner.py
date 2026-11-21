"""Episode loop and batch evaluation (machine vs machine)."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable

from .agents import Policy
from .env import BattlefieldEnv


def run_episode(env: BattlefieldEnv, blue: Policy, red: Policy, seed: int | None = None,
                on_step: Callable[[BattlefieldEnv, dict], None] | None = None) -> dict:
    obs = env.reset(seed)
    blue.reset()
    red.reset()
    total, done, info = 0.0, False, env.stats()
    while not done:
        actions = {"blue": blue.act(obs["blue"]), "red": red.act(obs["red"])}
        obs, rewards, done, info = env.step(actions)
        total += rewards["blue"]
        if on_step:
            on_step(env, info)
    return {**info, "blue_return": total}


def evaluate(env: BattlefieldEnv, blue: Policy, red: Policy, episodes: int, seed: int = 0) -> dict:
    outcomes: Counter[str] = Counter()
    sums: Counter[str] = Counter()
    for i in range(episodes):
        r = run_episode(env, blue, red, seed=seed + i)
        outcomes[r["outcome"]] += 1
        for k in ("delivered", "rescued", "step", "blue_alive", "blue_return", "hub_hp"):
            sums[k] += r[k]
    return {
        "episodes": episodes,
        "blue_win_rate": outcomes["blue"] / episodes,
        "red_win_rate": outcomes["red"] / episodes,
        "draw_rate": outcomes["draw"] / episodes,
        **{f"avg_{k}": v / episodes for k, v in sums.items()},
    }
