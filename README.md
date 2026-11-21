# bfsim — Battlefield Simulator for Multi-Agent UAV/UGV Systems

EDTH Berlin hackathon project. bfsim is an abstract, grid-based battlefield for testing how
UAV and UGV teams coordinate, using rule-based or learned strategies. It supports
**machine vs. machine** and **human vs. machine**, and lets operators tune constraints
(fuel, fog-of-war, jamming) to see how well a strategy adapts.

> **Scenario:** a logistics hub is cut off by enemy artillery and drone harassment. A small
> fleet must break the blockade. **UGVs** carry ammunition and medical supplies across
> ambush-prone terrain. **UAVs** scout ahead, draw off enemy drones, and jam their links.

## Quickstart

```bash
uv sync --extra viz            # numpy + pygame-ce (drop --extra viz for headless only)

uv run bfsim play              # YOU command the blue fleet vs the rule-based enemy
uv run bfsim play --as red     # you command the enemy drones instead
uv run bfsim watch             # machine vs machine in a window
uv run bfsim run               # machine vs machine in the terminal (ASCII)
uv run bfsim eval --episodes 100 --blue rule --red rule       # batch stats (JSON)

# vary scenario and constraints
uv run bfsim eval --scenario defense --jamming 0.3
uv run bfsim watch --config configs/supply_run_contested.toml
uv run bfsim eval --scenario rescue --no-fog --uav-fuel 30

uv run pytest
```

**Human controls:** `Tab` or click to select a unit · arrows/WASD to move · `J` to jam ·
`.` to hold · `Enter`/`Space` to end the turn · `G` to toggle god view · `Esc` to quit.
Units with no order this turn hold position. Selection moves to the next unit after each order.

## Scenarios

| name | blue wins when | notes |
|---|---|---|
| `supply_run` | most UGVs deliver to the hub | river, roads (ambush-prone), artillery and EW zones in the middle band |
| `defense` | the hub survives `max_steps` | waves of one-way attack drones every 15 steps; UGVs shuttle supplies (+2 hub HP each) |
| `rescue` | a UGV reaches the casualty and brings it back to the start zone | no hub air defense |

Maps are generated procedurally from `seed`, so the same seed always gives the same map.

## Mechanics

- **Units.** UGVs have 3 HP and carry cargo. Terrain sets their fuel cost: road/open 1,
  forest 2, rubble 3; water is impassable except at bridges. UAVs have 2 HP, fly over
  everything and see further. Enemy drones hunt blue units and dive on the hub.
- **Actions** (per unit, each step, both teams act at once): `STAY N S E W SPECIAL`.
  For UAVs, `SPECIAL` jams: each drone within 3 cells has an 80% chance to be suppressed
  for that step, and a suppressed drone has a 15% chance to crash. Jamming costs 2 fuel.
- **Threats.** Artillery zones shell random cells and hit UGVs only. Hidden ambushes do
  2 damage, or 1 if a scout has revealed them. Drones prefer to attack UAVs, which is how
  UAVs draw them off the convoy. A UGV in forest is half as likely to be hit. The hub has
  short-range air defense.
- **Constraints** (`[constraints]` in TOML or CLI flags):
  - `uav_fuel`, `ugv_fuel`: a UAV crashes when its fuel runs out; a UGV is stranded.
    Units refuel at the hub and in the start zone.
  - `fog_of_war`: blue sees only what its units have observed. UAVs reveal ambushes within
    sight; UGVs only reveal adjacent ones.
  - `jamming`: the chance per step that a blue unit loses its link. `ew_zones` jam any unit
    inside them. A jammed unit **repeats its last order** and its sensor picture never
    reaches the team.
  - Also: `max_steps`, sight radii, and unit/threat counts at the top level of the config.
- **Rewards** (zero-sum, red = −blue): +10 per delivery, pickup or evacuation, −3 per blue
  unit lost, ±20 for a win or loss, −0.01 per step.

## Code map

```
src/bfsim/
  config.py        ScenarioConfig + Constraints (TOML loadable)
  state.py         Terrain, Unit, World, Action
  scenarios.py     procedural map + scenario generation
  env.py           BattlefieldEnv: reset/step, combat, fog, jamming, objectives; obs_to_tensor()
  agents/          Policy interface, RandomPolicy, RuleBasedBlue/Red, A* pathing
  runner.py        run_episode / evaluate (machine vs machine)
  viewer.py        pygame watch + human play
  render_ascii.py  terminal renderer
  cli.py           `bfsim` command
configs/           ready-made scenario files
tests/
```

### Environment API

```python
from bfsim import BattlefieldEnv, ScenarioConfig, Constraints, obs_to_tensor

env = BattlefieldEnv(ScenarioConfig(name="supply_run", seed=0,
                                    constraints=Constraints(jamming=0.2, uav_fuel=40)))
obs = env.reset()                                   # {"blue": {...}, "red": {...}}
obs, rewards, done, info = env.step({"blue": {"ugv0": 3, "uav0": 5}, "red": {...}})
x = obs_to_tensor(obs["blue"])                      # [14, H, W] float32 planes for RL
```

To add a strategy, subclass `bfsim.agents.Policy`, implement `act(obs) -> {uid: Action}`,
and register it in `agents/__init__.py`. It is then available in `bfsim eval/watch/play`.

### Baseline (rule vs rule, 100 episodes, default config)

| scenario | blue win | random-blue win |
|---|---|---|
| supply_run | 0.88 | 0.00 |
| supply_run, `supply_run_contested.toml` | 0.62 | — |
| defense | 0.74 | 0.03 |
| defense, jamming 0.3 | 0.64 | — |
| rescue | 0.75 | — |

## Roadmap / ideas

- [ ] RL: PettingZoo/Gymnasium wrapper; PPO with parameter sharing; self-play blue vs red
- [ ] MuZero-style planning (the MCTS can run on a copy of the env, since it is deterministic per seed)
- [ ] Comparison dashboard: record human vs AI episodes (actions, losses, time-to-deliver) and plot them side by side
- [ ] Episode replay files (JSONL) and a web viewer for the demo
- [ ] Richer doctrine: convoy formation, decoy UAV runs, relay UAVs to restore comms in EW zones
