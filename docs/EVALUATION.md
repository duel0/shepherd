# Reproducible strategy comparison

`scripts/evaluate.ts` prints scenario metrics and independently checks tiny
assignment problems. It defaults to the held-out `evaluation` set and fails on
invalid metrics, non-repeatable outcomes or a disagreement with the exhaustive
reference. It does not tune weights or modify scenarios.

## Run

After Francesco's evaluation harness is integrated into the current checkout:

```powershell
node --import tsx scripts/evaluate.ts --set evaluation --repetitions 2 --output docs/evaluation-results.json
```

Until then, use an isolated checkout of his branch. The recorded results use
commit `088ae43a70e7f14d00e74162c6955c633063a883`:

```powershell
git worktree add --detach ../.validation/francesco-eval 088ae43a70e7f14d00e74162c6955c633063a883
cd ../.validation/francesco-eval
npm.cmd ci
cd ../../edth-berlin
node --import tsx scripts/evaluate.ts --harness ../.validation/francesco-eval/apps/server/test/harness.ts --set evaluation --repetitions 2 --output docs/evaluation-results.json
```

The validation checkout already exists on Vincenzo's machine; do not recreate it
there. `--set tuning` runs only tuning scenarios; `--set all` explicitly selects
both. Repetitions must be 1–10. Outcome metrics must match between repetitions;
compute and wall-clock durations may vary. Every run uses the same approval
policy: ask-all authority with immediate approval of each proposed plan.

The JSON report contains raw measurements, per-run durations, the selected set,
and a SHA-256 digest covering harness, engine/shared sources, scenario inputs,
roads, waterways, graphics and elevation. The companion Markdown contains tables
for slides. A missing local harness produces an explicit dependency error rather
than silently inventing a substitute.

## What is compared

End-to-end harness runs compare the three strategies Francesco exposes:

- `priority-rule`: priority first, soonest feasible free vehicle.
- `greedy`: ranked objective, one need at a time.
- `optimal`: branch and bound over the joint assignment using the ranked objective.

Each uses the same initial scenario, disturbances, objective and approval policy.
Their subsequent vehicle states and received observations can diverge because
their decisions differ. These are not frozen-observation replay comparisons.

The harness currently constructs `Planner` on the authoritative `Simulation`,
rather than the live worker's observed mirror. It therefore does **not** establish
production information isolation or equivalence to the worker/command-batch path.
Live-path regressions are separate tests. A production comparison still needs a
common observed-frame runner for the legacy/current and new planners.

Tiny cases compare priority rule, greedy, a cost-only optimum representing the
older objective, the ranked planner, and an independent exhaustive reference.
The exhaustive implementation has no production bounds, ordering or comparator;
each chosen assignment is also rescored to check feasibility and resource
exclusivity. These cases test assignment behavior, not an end-to-end old/new
vehicle-model comparison.

## Recorded findings

See [evaluation-results.md](evaluation-results.md) and
[evaluation-results.json](evaluation-results.json). Two repetitions produced the
same non-timing outcome for every scenario/strategy pair.

The three scenarios show the **same delivery and primary-objective counts** for
all strategies. Energy use differs slightly. These runs do not demonstrate a
mission-completion advantage for the ranked joint planner.

The constructed scarce-vehicle assignment does distinguish greedy from the
optimum: greedy uses the only flexible vehicle on the urgent task, leaving the
other task unserved (cost 5,010); the joint solution serves both (cost 32). These
are abstract model costs with an unserved-task penalty, not elapsed minutes or
measured operational savings.

The second tiny case exposes an objective tradeoff: a cost-only solution costs 4
but misses a primary deadline; ranked planning and exhaustive reference choose
cost 102 with no primary deadline missed. This shows what the ranking chooses,
not that a different algorithm creates extra resources.

## Measurement limits

`computeMs` is the harness's sum of proposal `solveMs`. The planner currently runs
branch and bound even when selecting a baseline strategy, and planning runs that
produce no proposal are not included. Do not use this column to claim isolated
solver speed or live worker latency. `wallMs` includes simulation and invariant
checks and is not a replanning measurement either.

Energy is total consumed charge across the fleet in full-battery units, excluding
recharges/swaps. Missed deadlines include tasks not completed by the observation
horizon. Reassignments and primary objectives follow the harness definitions.
Physical energy use and operational performance have not been validated.
