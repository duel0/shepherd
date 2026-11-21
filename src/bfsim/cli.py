"""Command line entry point: `bfsim run | eval | play | watch`."""

from __future__ import annotations

import argparse
import json
import time

from .agents import REGISTRY, make_policy
from .config import SCENARIOS, ScenarioConfig
from .env import BattlefieldEnv
from .render_ascii import render
from .runner import evaluate, run_episode


def _cfg(args) -> ScenarioConfig:
    cfg = ScenarioConfig.from_toml(args.config) if args.config else ScenarioConfig()
    if args.scenario:
        cfg.name = args.scenario
    cfg.seed = args.seed
    c = cfg.constraints
    if args.no_fog:
        c.fog_of_war = False
    if args.jamming is not None:
        c.jamming = args.jamming
    if args.uav_fuel is not None:
        c.uav_fuel = args.uav_fuel
    if args.ugv_fuel is not None:
        c.ugv_fuel = args.ugv_fuel
    if args.max_steps is not None:
        c.max_steps = args.max_steps
    cfg.__post_init__()
    return cfg


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="bfsim", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, help_ in [("run", "one episode in the terminal (ASCII)"),
                        ("eval", "batch machine-vs-machine evaluation"),
                        ("watch", "machine vs machine in a pygame window"),
                        ("play", "human vs machine in a pygame window")]:
        s = sub.add_parser(name, help=help_)
        s.add_argument("--config", help="TOML scenario file (see configs/)")
        s.add_argument("--scenario", choices=SCENARIOS)
        s.add_argument("--seed", type=int, default=0)
        s.add_argument("--no-fog", action="store_true")
        s.add_argument("--jamming", type=float, help="per-step comms loss probability [0-1]")
        s.add_argument("--uav-fuel", type=int)
        s.add_argument("--ugv-fuel", type=int)
        s.add_argument("--max-steps", type=int)
        if name != "play":
            s.add_argument("--blue", default="rule", choices=sorted(REGISTRY["blue"]))
            s.add_argument("--red", default="rule", choices=sorted(REGISTRY["red"]))
        if name == "play":
            s.add_argument("--as", dest="human", default="blue", choices=["blue", "red"])
            s.add_argument("--ai", default="rule", help="policy for the machine side")
        if name == "eval":
            s.add_argument("--episodes", type=int, default=50)
        if name == "run":
            s.add_argument("--delay", type=float, default=0.1)
        if name == "watch":
            s.add_argument("--fps", type=float, default=4.0)
    args = p.parse_args(argv)
    env = BattlefieldEnv(_cfg(args))

    if args.cmd == "eval":
        res = evaluate(env, make_policy("blue", args.blue, args.seed), make_policy("red", args.red, args.seed),
                       args.episodes, seed=args.seed)
        print(json.dumps({"scenario": env.cfg.name, "blue": args.blue, "red": args.red, **res}, indent=2))
    elif args.cmd == "run":
        def show(e, info):
            print("\033[H\033[2J" + render(e.world, fog=e.cfg.constraints.fog_of_war))
            for ev in info["events"]:
                print("  ", ev)
            time.sleep(args.delay)
        res = run_episode(env, make_policy("blue", args.blue, args.seed), make_policy("red", args.red, args.seed),
                          seed=args.seed, on_step=show)
        print(json.dumps(res, indent=2))
    else:
        from .viewer import play
        if args.cmd == "watch":
            res = play(env, make_policy("blue", args.blue, args.seed), make_policy("red", args.red, args.seed),
                       seed=args.seed, fps=args.fps)
        else:
            machine = make_policy("red" if args.human == "blue" else "blue", args.ai, args.seed)
            blue, red = (None, machine) if args.human == "blue" else (machine, None)
            res = play(env, blue, red, seed=args.seed)
        print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
