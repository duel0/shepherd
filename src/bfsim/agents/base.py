from __future__ import annotations

import numpy as np

from ..state import N_ACTIONS, Action


class Policy:
    """Base class. Subclass and implement `act`. Plug RL agents in here too."""

    def __init__(self, seed: int | None = None):
        self.rng = np.random.default_rng(seed)

    def reset(self) -> None:
        pass

    def act(self, obs: dict) -> dict[str, Action]:
        raise NotImplementedError


class RandomPolicy(Policy):
    def act(self, obs: dict) -> dict[str, Action]:
        return {u["uid"]: Action(int(self.rng.integers(N_ACTIONS))) for u in obs["units"]}
