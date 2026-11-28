# Multi-Vehicle Task Allocation for a Single Human Operator

A group of UAVs, UGVs, or USVs may perform search, patrol, transport, or communication-relay missions. During a mission, a vehicle may lose power, fail, lose communication, or receive a higher-priority task. One operator cannot continuously control every vehicle and needs support for allocation and replanning.

Build a multi-vehicle task-allocation simulator that assigns missions based on vehicle capability, location, remaining energy, and communication status. When conditions change, the system should propose a revised plan while preserving human approval and override. Teams should show how the product would integrate with an operator workflow and remain understandable as the number of vehicles and missions grows.

## Context

No physical vehicle is required. Use a common JSON scenario with vehicle and mission data, if available, or create a documented test scenario.

## Operational Scenario

A German logistics company supporting Panzerbrigade 45 in Lithuania runs resupply along a 40 km stretch behind the NATO forward line. One operator at the forward support point controls 6 UGVs (ammunition, water, batteries), 4 UAVs (route reconnaissance) and 2 drones acting as radio relays.

At 03:10 three things happen within ten minutes: one UGV reports 18% battery halfway to a company position; a relay drone loses its link to two UGVs because of GNSS and radio jamming near the border; and a platoon requests urgent delivery of blood products and drone batteries for a casualty and a counter-drone team.

The system proposes a new plan: the low-battery UGV returns, a spare UGV takes over its load, a reconnaissance UAV is reassigned as a relay to restore the link, and the medical delivery gets top priority on the fastest route already scouted. It shows why for each change. The operator approves two changes, overrides one (a route she knows is under observation), and the system re-plans around her decision.

## Expected Weekend Deliverables

- Create simulated vehicles with different capabilities, locations, and energy levels.
- Define several task types and completion conditions.
- Simulate vehicle failure, communication loss, and a new high-priority task.
- Generate a revised task allocation that the operator can approve or modify.
- Display progress and decision reasons on a map, timeline, or animation.
- Describe integration with an operator system and demonstrate how the workflow changes as fleet or mission size increases.

## Evaluation Focus

Mission completion, replanning speed, resource efficiency, human-control design, explainability, integration feasibility, scalability to larger fleets, operational demand, and clarity of the demonstration.

## Getting started (SHEPHERD)

Requires Node 22+. See [SPEC.md](SPEC.md) for the full specification, [docs/ALGORITHMS.md](docs/ALGORITHMS.md) for how the planner decides (A*, greedy vs. branch and bound, references), [docs/DEMO.md](docs/DEMO.md) for the live 03:10 run-of-show, and [docs/QA.md](docs/QA.md) for jury Q&A.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for state ownership, the independent
monitor, planning worker, command receipts, protocol and regression checks.

```bash
npm install
npm run dev
```

`npm run dev` starts three processes together:
- **Server** on `:8787` (simulation loop, monitor, planning worker, WebSocket `/ws`)
- **SHEPHERD (operator console)** on http://localhost:5173
- **Injector Engine (exercise control)** on http://localhost:5174

Injector's **BUILDER** edits separate scenario drafts, with optional generation
through Codex SDK or Claude Agent SDK. AI is disabled by default; manual editing,
validation, saving and export work without accounts. See
[Scenario Builder setup and smoke tests](docs/SCENARIO_BUILDER.md).

For two simultaneous operators, start with `SHEPHERD_MODE=multi-demo` and open
`?demo=supervisor`, `?demo=operator-a` and `?demo=operator-b` on port 5173.
The supervisor assigns fleets/missions; P1/P2 loans require bilateral consent,
exclusive control and final server checks. Demo identities are selectable, not
authentication. See [multi-operator setup, behavior and tests](docs/MULTI_OPERATOR.md).

**Two-screen setup:** put **SHEPHERD** (`:5173`) on the operator/main screen and the **Injector Engine** (`:5174`) on a second screen (or side window). SHEPHERD only sees what vehicle radios report (last known state when a link drops) and proposes plans for human approval. The Injector Engine sees ground truth, owns the exercise clock, and lets exercise control fire scripted beats, faults, jamming zones, or ad-hoc task requests live.

Frontend connection reliability: a global banner appears while disconnected, waiting
for data, or after 5 seconds without a tick. Freshness uses elapsed real time, so a
paused simulation remains live while server ticks arrive. Commands are not sent
until fresh ticks resume; they are never queued for replay. A connection without
ticks is closed after 10 seconds and retried after one second. Reconnecting clears
old telemetry history. Incoming proposals update the PLAN badge without switching
the open panel. Run `npm run test:web` for frontend state and freshness checks.

Operator controls: **Ctrl/Cmd+click** adds or removes a vehicle; **Shift+drag**
selects a group on the map (**Ctrl+Shift+drag** adds to it). **Select UGVs** selects
all tracked ground vehicles. Right-click the map with a selection, or use its
toolbar, to **Return to base** or **Assign tasks**. Assignment uses free selected
vehicles and pending deliveries, with per-vehicle receipts. Return orders
interrupt current work; acceptance is distinct from completion. Escape clears
the selection. Controls require a fresh connection and never queue offline.

**Sound off/on** in the top bar enables local tones for new warning/critical
episodes and escalations. Existing alerts stay silent; bursts are coalesced and
rate-limited using wall time. Sound starts muted and needs a click to enable.

In **TASKS → Review the night**, the brief links findings to retained evidence.
Reviews autosave every five seconds and before reset to `data/reviews/` (override
with `SHEPHERD_REVIEW_DIR`). Use **Save session**, **Export JSON**, or the saved
session selector. Saved reviews remain available after restart; simulation state
and commands are not restored. An abrupt stop may lose the last unsaved updates.

Road data for the Rūdninkai–Šalčininkai–Eišiškės corridor is pre-built in `data/roads.json` from OpenStreetMap (© OpenStreetMap contributors, ODbL). To rebuild it: `npm run fetch:roads && npm run build:roads`.
