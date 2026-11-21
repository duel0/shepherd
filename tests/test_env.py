import numpy as np
import pytest

from bfsim import Action, BattlefieldEnv, Constraints, Kind, ScenarioConfig, obs_to_tensor
from bfsim.agents import RandomPolicy, RuleBasedBlue, RuleBasedRed
from bfsim.runner import evaluate, run_episode
from bfsim.state import Terrain


@pytest.mark.parametrize("name", ["supply_run", "defense", "rescue"])
def test_episode_terminates(name):
    env = BattlefieldEnv(ScenarioConfig(name=name, seed=1))
    r = run_episode(env, RuleBasedBlue(0), RuleBasedRed(0), seed=1)
    assert r["outcome"] in {"blue", "red", "draw"}
    assert r["step"] <= env.cfg.constraints.max_steps


def test_deterministic_with_seed():
    env = BattlefieldEnv(ScenarioConfig(seed=3))
    a = run_episode(env, RuleBasedBlue(0), RuleBasedRed(0), seed=3)
    b = run_episode(env, RuleBasedBlue(0), RuleBasedRed(0), seed=3)
    assert a == b


def test_zero_sum_rewards():
    env = BattlefieldEnv(ScenarioConfig(seed=0))
    obs = env.reset()
    pb, pr = RandomPolicy(0), RandomPolicy(1)
    _, rew, _, _ = env.step({"blue": pb.act(obs["blue"]), "red": pr.act(obs["red"])})
    assert rew["blue"] == -rew["red"]


def test_fog_hides_unexplored_cells():
    env = BattlefieldEnv(ScenarioConfig(seed=0))
    obs = env.reset()["blue"]
    assert (obs["terrain"] == -1).any()
    env = BattlefieldEnv(ScenarioConfig(seed=0, constraints=Constraints(fog_of_war=False)))
    assert not (env.reset()["blue"]["terrain"] == -1).any()


def test_ugv_cannot_enter_water_and_uav_fuel_burns():
    env = BattlefieldEnv(ScenarioConfig(seed=0))
    env.reset()
    w = env.world
    ugv = w.units["ugv0"]
    x, y = ugv.pos
    w.terrain[y, x + 1] = Terrain.WATER
    w.ambushes.clear(); w.artillery.clear(); w.ew_zones.clear()
    env.step({"blue": {"ugv0": Action.E}})
    assert ugv.pos == (x, y)
    uav = w.units["uav0"]
    uav.pos = (w.width // 2, 0)  # away from the start zone, where units refuel
    f = uav.fuel
    env.step({"blue": {"uav0": Action.SPECIAL}})
    assert uav.fuel == f - 2 and uav.jamming


def test_full_jamming_repeats_last_action():
    env = BattlefieldEnv(ScenarioConfig(seed=0, constraints=Constraints(jamming=1.0)))
    env.reset()
    env.world.ew_zones.clear()
    uav = env.world.units["uav0"]
    p = uav.pos
    env.step({"blue": {"uav0": Action.E}})  # ignored: link is down, repeats STAY
    assert uav.pos == p and not uav.comms


def test_obs_tensor_shape():
    env = BattlefieldEnv(ScenarioConfig(seed=0))
    t = obs_to_tensor(env.reset()["blue"])
    assert t.shape == (14, 16, 24) and t.dtype == np.float32


def test_rule_beats_random():
    env = BattlefieldEnv(ScenarioConfig())
    rule = evaluate(env, RuleBasedBlue(0), RuleBasedRed(0), episodes=10)
    rand = evaluate(env, RandomPolicy(0), RuleBasedRed(0), episodes=10)
    assert rule["blue_win_rate"] > rand["blue_win_rate"]


def test_config_rejects_unknown_keys():
    with pytest.raises(ValueError):
        ScenarioConfig.from_dict({"name": "supply_run", "bogus": 1})
