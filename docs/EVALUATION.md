# Reproducible strategy comparison

`scripts/evaluate.ts` prints scenario metrics and independently checks tiny
assignment problems. It defaults to the held-out `evaluation` set and fails on
invalid metrics, non-repeatable outcomes or a disagreement with the exhaustive
reference. It does not tune weights or modify scenarios.

## Run

Francesco's evaluation harness is integrated into the current checkout:

```powershell
node --import tsx scripts/evaluate.ts --set evaluation --repetitions 2 --output docs/evaluation-results.json
```

The results were refreshed on 2026-11-28 using this checkout's integrated engine.
`npm run evaluate` is a shortcut for the command above. No extra worktree is
needed. `--set tuning` runs only tuning scenarios; `--set all` explicitly selects
both. Repetitions must be 1–10. Outcome metrics must match between repetitions;
compute and wall-clock durations may vary. Every run uses the same approval
policy: ask-all authority with immediate approval of each proposed plan.

The JSON report contains raw measurements, per-run durations, the selected set,
and a SHA-256 digest covering harness, engine/shared sources, scenario inputs,
roads, waterways, graphics and elevation. The companion Markdown contains tables
for slides. A missing local harness produces an explicit dependency error rather
than silently inventing a substitute.

## What is compared

### Identical-observation production workers

```powershell
npm.cmd run evaluate:observed
```

This writes `docs/observed-evaluation-results.json` and `.md`. Each capture is
serialized once and supplied to fresh production workers for priority-rule,
greedy, cost-only, ranked exact and ranked budgeted strategies. Frame SHA-256
hashes identify the common input. Comparison workers have ASK ALL authority;
the runner rejects any emitted execution intent. A scarce two-request frame
uses the real road graph and received vehicle reports.

At t=605, greedy proposes one delivery and leaves 40 points of task value
unserved; ranked exact proposes both, leaving zero. Both predict one missed
primary deadline. This shows an assignment difference, not completed missions
or proof of an on-time medical delivery. See the generated report for all frames.

Cost-only means the older scalar objective on the current engine and vehicle
model. It is not the historical planner binary. Frozen frames measure proposed
assignments, predicted objectives and proof status; rollout metrics below measure
completed objectives, deadlines, energy and reassignment. Worker timing includes
startup and routing. Budgeted search is validated against the updated planner,
but remains opt-in and does not stream intermediate proposals.

### Scenario rollouts and independent tiny references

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
Live-path regressions are separate tests. `evaluate:observed` supplies the
common observed-frame comparison
for current ranked/baseline strategies and the older cost-only objective.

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

After integrating `origin/main` through `e16fe98`, `eval-blackout-wind` completes
3/6 deliveries with priority-rule and 4/6 with greedy or optimal; deadline counts
are 0 met / 2 missed versus 1 met / 1 missed. In `eval-swarm-failure`, optimal
completes 3/7 deliveries versus 2/7 for both baselines, while consuming more
energy (11.643 full-battery units versus 10.867). `eval-mass-casualty` completes
5/8 deliveries with every strategy. Primary-objective counts remain equal across
strategies in each scenario. These are harness outcomes under the information
limits above, not evidence of operational performance or a universal advantage.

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
