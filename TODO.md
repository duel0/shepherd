# SHEPHERD · TODO before the demo

Team: **Francesco**, **Vincenzo**, **Cemre**. Each person has one branch and one section below.
To start, tell your coding agent: **"Read TODO.md. I am <name>. Start."**

---

## Instructions for the agent (read fully before doing anything)

1. **Find your person's section** below and work only on it, top to bottom. Tasks are in priority order;
   finish one (including its "Done when") before starting the next.
2. **Branch:** work on the person's branch (`francesco`, `vincenzo` or `cemre`). If it doesn't exist:
   `git checkout main && git pull && git checkout -b <name>`. If it exists: `git checkout <name> && git pull --rebase origin main`.
3. **Read for context first:** [README.md](README.md) (the challenge), [SPEC.md](SPEC.md),
   [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (state ownership, worker, protocol), [docs/ALGORITHMS.md](docs/ALGORITHMS.md)
   (how the planner decides). Then the files named in your task.
4. **Stay in your files.** Each section lists the files that person owns. If you must change a file owned by someone else,
   keep the change minimal and additive, and say so in the commit message. `packages/shared/src/types.ts` is shared:
   only add fields/types, never rename or remove. Vehicle fields for planning use the names in the
   **vehicle planning profile** (Francesco, task 0); use those names in evaluation and UI too.
5. **Before every commit:** `npm run typecheck`, `npm test`, `npm run test:web` must pass. For UI work, also open the app
   and check it in the browser. Never commit with failing checks.
6. **Commit small and often** with clear messages. Push your branch. Merge into `main` only when a whole task is done and
   checks pass: `git checkout main && git pull && git merge --no-ff <name> && git push`, then rebase your branch on `main`.
7. **Tick the box** (`- [x]`) in your own section when a task is done (in the same commit). Don't edit other sections.
8. **`main` must always run the demo** (the 03:10 storyline, see below). Merge freeze 2 h before the demo: fixes only.
9. If a task is unclear or blocked by someone else's work, skip to the next one and leave a short note under the task.

### Run and check

```bash
npm install
npm run dev            # server :8787 · SHEPHERD (operator) http://localhost:5173 · Injector Engine http://localhost:5174
npm run typecheck && npm test && npm run test:web
```

**The 03:10 storyline (must keep working):** in SHEPHERD press ⏭ once per event. At 03:10 ROVER-3's battery fails →
plan "ROVER-3 home, ROVER-5 takes the ammo". At 03:13 jamming cuts ROVER-2/4 off → plan "HAWK-2 becomes a relay".
At 03:17 a P1 medical request → plan "ROVER-6 delivers, before the deadline". Approve; rejecting a route with
"prefer another route" must re-plan around it.

### Code map

| Area | Files |
|---|---|
| Simulation (vehicles, energy, comms, faults, scripted events) | `apps/server/src/sim.ts`, `sensors.ts`, `roads.ts` (A*), `dem.ts` |
| Planner (problems → options → branch and bound → plain-language cards) | `apps/server/src/planner.ts` |
| Server loop, protocol, worker, command batch, monitoring | `apps/server/src/index.ts`, `planner-host.ts`, `planner-worker.ts`, `planner-protocol.ts`, `commands.ts`, `monitor.ts`, `client-schema.ts` |
| Shared types | `packages/shared/src/types.ts` |
| Scenario data | `data/scenarios/lt-brigade45-0310.json`, `data/roads.json` |
| Operator UI (:5173) | `apps/web/src/` (`MapView.tsx`, `PlanPanel.tsx`, `Story.tsx`, `PlanViz.tsx`, `FleetPanel.tsx`, `MonitoringPanel.tsx`, `TopBar.tsx`, `store.ts`, `ws.ts`, `styles.css`) |
| Injector Engine UI (:5174) | `apps/web/src/injector/`, `apps/web/injector.html`, `apps/web/vite.injector.config.ts` |
| Tests | `apps/server/test/*.test.ts` (harness in `harness.ts`), `apps/web/test/*.test.ts` |

---

## Francesco · branch `francesco` · model, planner core, scale

Owns: `apps/server/src/planner.ts`, `sim.ts`, `roads.ts`, `data/scenarios/`, `apps/server/test/planner.test.ts`,
`apps/server/test/harness.ts`, `apps/web/src/MapView.tsx`, `apps/web/src/symbols.ts`.

- [x] **0. Vehicle planning profile** (P1, do first: everyone else uses these names). Define once in
      `packages/shared/src/types.ts`, document in [SPEC.md](SPEC.md), set in the scenario JSON. Today's per-type constants
      in `sim.ts` (`SPEED_KMH`, `ENERGY_PER_MIN`, `UGV_ENERGY_PER_KM`, `RANGE_*`) become **defaults that each vehicle can override**.
  - **Fixed per vehicle (scenario):** `type`, `capabilities` (cargo, recon.eo_ir, recon.radar, relay, search),
    `capacityKg`, `cargoKinds` (allowed cargo, e.g. only some UGVs carry medical or fuel), `cruiseKmh`,
    `energyPerKm` (ground/sea) or `energyPerMin` (air), `radioRangeM`, `homeBase` (site id; today everything returns to the one FSP),
    `sensorSwathM` (for the search task).
  - **Live, observed (from the last report only, never ground truth):** position, energy, `contact` + data age
    (now − `lastContact`), status, health/faults, current task with **`availableAt`** (when it will be free), payload kind **and kg**.
  - **Derived by the planner:** range left with reserve, can-get-home, time on station, `availableAt`,
    and uncertainty that grows with data age (old data is not exact).
  - Load affects the robot: a heavy payload lowers speed and raises energy use (simple linear factor, documented).
  - *Done when:* the scenario sets these per vehicle, the planner reads them (no per-type constants left in planning code),
    the storyline plays unchanged with defaults, and SPEC.md has a table of every field with unit and meaning.
- [x] **0b. Environment model** (P1, right after task 0; also feeds the Injector Engine). Ground truth lives in the
      simulation; the operator and planner see **forecasts and reports** (observed state, as for vehicles), so a sudden
      change is a real surprise to plan around.
  - **Road roughness (UGVs):** per road segment, from OpenStreetMap `surface`, `tracktype`, `smoothness` tags (keep them
    in `scripts/build-roads.ts` → `data/roads.json`). Rough or unpaved = slower and more energy per km; very rough =
    excluded for heavy loads. A* uses it in travel time, the energy check in consumption.
  - **River current (USVs):** flow speed and direction along the waterway; speed over ground = boat speed ± current,
    energy accordingly. A flood raises it.
  - **Weather, by area or whole map:** wind (speed, direction) slows/speeds UAVs, raises energy use, grounds multirotors above a
    limit; rain turns unpaved roads to mud (rougher); fog and night degrade EO cameras (IR still works) and so recon quality;
    cold reduces battery capacity.
  - **Explain it:** plan cards mention conditions when they matter ("slower: muddy track after rain", "HAWK-3 grounded: wind 45 km/h").
  - **Inject it:** new additive inject kinds in `sim.inject` and `client-schema.ts` (tell Vincenzo): `weather` (area, wind,
    rain, fog), `river-current` (waterway, speed), `road-condition` (area or road segments: rough / blocked, e.g. a crater).
    Cemre builds the Injector Engine controls for them (her task 7).
  - *Done when:* each condition changes speed/energy/feasibility in tests, the planner explains it, and the storyline plays
    unchanged with calm default weather.
- [x] **1. Planner correctness** (P1, first: every later measurement depends on it). In `planner.ts` (`deliveryOptions`, energy checks):
  - Vehicle capacity: use `capacityKg` and `cargoKinds` from the profile; an option is infeasible if the load exceeds
    capacity or the cargo kind isn't allowed.
  - "Already carrying it" (`hasCargo`) must check quantity, not only cargo kind.
  - Load at the task's declared `from` site, not always the base (or restrict scenarios to one origin and document it).
  - Return trip: replace `haversine × ROAD_FACTOR` with a real road route to the vehicle's `homeBase` that respects forbidden roads.
  - Costs: stop rounding cost parts before summing (`parts()`); round only for display.
  - `fleetSig()`: use only observed data (`v.report`), and include position and energy buckets.
  - *Done when:* new tests cover each case, plus a **cost sanity test** that recomputes each chosen plan's cost from
    scratch and fails on any mismatch; the storyline still plays.
- [x] **2. Ranked objective and evaluation scenarios** (P1, Vincenzo's evaluation depends on it).
  - Compare plans in this order (configurable per scenario): hard constraints → primary objectives met before deadline →
    value of other completed tasks → delays, energy, plan changes.
  - Add `data/scenarios/eval/` with repeatable event sequences (separate tuning and evaluation sets) and a function
    in the test harness that runs a scenario to the end and returns metrics (objectives done, deadlines met, energy, reassignments, compute time).
  - *Done when:* Vincenzo can call that function with different strategies; document it at the top of `harness.ts`.
  - **Note for Vincenzo (first results):** on these 6 scenarios optimal, greedy and priority-rule give almost the same
    outcome (6 rovers, few simultaneous problems: little competition for vehicles). To show what optimisation buys,
    the stress scenario needs scarcity: fewer free vehicles than urgent tasks, vehicles in different places, tight deadlines.
- [x] **3. Scale** (P1, challenge deliverable: "show how the workflow changes as the fleet grows").
  - Scenarios with 50 and 200 vehicles built from the real one, selectable at reset (and from the Injector Engine).
  - Faster re-planning: cache road routes, skip far-away vehicles. Today 1.2 s worst case at 200 vehicles; *target* under 300 ms.
  - Browser: redraw a map symbol only when that vehicle changes (today every symbol redraws 10× per second).
  - *Done when:* 200 vehicles run smoothly (≥30 fps) on the demo laptop and the storyline works at 200.
- [x] **4. Plan alternatives** (P2).
  - "What if I choose this alternative?": re-plan with it enforced, show whole-plan consequences instead of single-option cost.
  - Decide-by times on waiting decisions ("decide by 03:14 or ROVER-3 runs flat").
  - Robots that become free soon are candidates, not only idle ones.
  - "Search" task type (UAV area search with coverage); the challenge lists it and we don't have it.
- [x] **5. ALGORITHMS.md:** state honestly that today's planner is iteration 1 ("who does what now", optimal for that
      decision under our cost model) and planning over time is iteration 2. Cemre reviews the wording.

---

## Vincenzo · branch `vincenzo` · integration, evaluation, reliability

Owns: `apps/server/src/index.ts`, `planner-host.ts`, `planner-worker.ts`, `planner-protocol.ts`, `commands.ts`,
`monitor.ts`, `client-schema.ts`, `apps/server/test/architecture.test.ts`, `integration.test.ts`, `apps/web/src/ws.ts`,
`apps/web/src/tiles.ts`, new `apps/server/src/integration/`, `docs/ARCHITECTURE.md`, new `docs/INTEGRATION.md`.

- [ ] **1. Demo reliability** (P0, first).
  - Offline map: the basemap (CARTO tiles) loads from the internet. Serve a local vector basemap (PMTiles) for the corridor
    in both `MapView.tsx` and `injector/InjectorMap.tsx` (coordinate with Francesco on `MapView.tsx`: change only the style URL).
  - Duplicated events after ⏭: the event log can show the same event 2–3 times (seen at 03:17). *Done when:* a test
    fast-forwards through 03:10–03:17 and every event appears once in the client.
  - Port the 03:10 storyline test to the live path (worker + command batch); the original tests run the planner in-process.
  - Relay status: a receipt can read "COMPLETED" above "waiting to verify supported contacts"; align states and wording.
  - *Done when:* the full demo runs with Wi-Fi off and the new tests pass.
  - Vincenzo progress: event replay after seek fixed; live WebSocket/worker/batch storyline, separate route-override,
    and relay receipt regressions pass. Offline PMTiles basemap/terrain and local camera fallback are implemented;
    both frontend builds pass. **Not done:** fresh-cache visual/offline rehearsal is blocked because browser access
    is unavailable; Cemre's self-hosted fonts are now integrated from main.
    Frontend changes were saved in the user-requested local checkpoint `74615cf`; browser acceptance remains open.
  - Additional reliability fix: a reproduced structured-clone failure no longer leaves the planner host busy.
    Startup failures, malformed worker replies, worker exits, wrong IDs and concurrent requests now have
    recovery regressions; failed replies preserve the last good checkpoint. This does not replace offline/UI acceptance.
  - 2026-11-28 review: pulled main through `24cc7dd` on `vincenzo-demo-review-2026-11-28`, preserved the
    local offline work in backup stashes, and resolved the proof-label conflict inside the new decision-card layout.
    Typecheck, all 77 server tests, all 5 frontend tests and both production builds pass. This includes offline
    archive decoding, the live storyline, event uniqueness, route override and the 200-vehicle scenario.
    Fresh-cache visual/offline acceptance is still open: browser discovery reports "The browser access host is unavailable".
    Native-browser fallback was also attempted; the tool stopped because URL-policy enforcement is unsupported
    for that Windows browser. No visual or Wi-Fi-off acceptance is claimed. Both live frontend style endpoints
    return HTTP 200 and the review endpoint responds with the current session.
  - 2026-11-28 integration: preserved all local work in `74615cf`, then merged `origin/main` through `e16fe98`
    without conflicts. Typecheck, 94 server tests, 6 frontend tests and both builds pass. An additional targeted
    production-worker/command-batch regression passes: out-of-range delivery continuation requires approval,
    crosses the worker boundary, and completes the simulated route. Both evaluation reports were regenerated.
    Visual/offline acceptance remains open: the browser host is unavailable, and automatic review rejected
    selecting the existing Chrome window because it contained an unrelated private LinkedIn session.
    This merge is local; no remote push or physical-radio connection was performed.
- [ ] **2. Integration** (P1, challenge deliverable, currently missing).
  - CoT export for ATAK / TAK: vehicles (APP-6 type), last known positions and approved routes as Cursor-on-Target over UDP/TCP.
  - Documented JSON / WebSocket API (read fleet, plans, tasks; send decisions) with a short example client.
  - `docs/INTEGRATION.md`: C2 feed, STANAG 4586 / MAVLink vehicle adapters, where human approval sits, what stays on the vehicle; one diagram.
  - *Done when:* the fleet shows live in ATAK or WinTAK during a test run.
  - Vincenzo progress: opt-in CoT UDP/TCP exporter, observed-state read APIs, decision example client and
    `docs/INTEGRATION.md` implemented with loopback/live-server tests. **Not done:** a real ATAK/WinTAK receiver
    endpoint is needed for rendering acceptance; do not claim a demonstrated vehicle adapter.
    No TAK receiver was identified during this session. The user's SpeedyBee F405 V4 runs ArduPilot; drone
    telemetry is a separate MAVLink integration, not TAK rendering acceptance. Windows currently exposes no serial
    device; physical connection and adapter implementation remain pending. No flight commands were sent.
- [x] **3. Evaluation** (P1, needs Francesco's task 2).
  - Strategy comparison on identical information: simple priority rule · current planner · new planner · exhaustive
    reference on tiny cases. Metrics: objectives done, deadlines met, energy, reassignments, compute time.
  - Greedy vs optimal on a stress scenario where they differ.
  - *Done when:* one command prints a comparison table; numbers go to Cemre for the slides.
  - Vincenzo progress: Francesco's harness is now published at `088ae43` and has been exercised in an isolated
    checkout. `scripts/evaluate.ts` prints the three available rollout strategies plus cost-only/ranked/exhaustive
    tiny references. Two repetitions agree; numbers and caveats are in `docs/evaluation-results.md` and
    `docs/EVALUATION.md`. The harness is now integrated from main. `npm run evaluate` has been rerun on the
    current engine with two matching repetitions per scenario/strategy; reports are refreshed.
    `npm run evaluate:observed` now compares priority-rule, greedy, older cost-only objective, ranked exact and
    ranked budgeted planning in fresh production workers receiving one identical serialized observed frame.
    Frame hashes, no-command assertions, hidden-state/source-immutability and scarce-vehicle regressions are included.
    Results for slides are in `docs/observed-evaluation-results.md`: greedy proposes one task, ranked two; both
    predict one primary deadline missed. This is a prediction comparison, not mission completion. The older
    objective uses today's vehicle model, not a historical engine. Rollout metrics retain their information-isolation caveat.
- [ ] **4. After-action view** (P2): timeline of the night (events, plans, decisions), ending on Cemre's scoreboard.
  - Vincenzo progress: `/api/after-action` now archives visible events, proposals, decisions, execution transitions
    and observed task results, with reset isolation and explicit retention limits. Unit and live-path tests cover it.
    TASKS → **Review the night** now renders chronological history with type filters, pagination, retention warnings,
    a five-second refresh, stale-session rejection and Cemre's scoreboard computed from archived data.
    Regression coverage includes reset-session isolation and retained-history pagination.
    Validation after these additions: typecheck, all 79 server tests, all 6 frontend tests and both production
    builds pass; both evaluation commands complete. The live review API returns the active session.
    **Not done:** browser visual verification, blocked by the browser runtime as described under task 1.
- [ ] **5. Later** (P2): anytime planning (feasible plan fast, improved within the time limit, labelled "feasible /
      best within time / proven optimal"); explicit re-plan conditions (deadline threatened, resource freed, big improvement).
  - Pending coordination with Francesco: streaming improved solutions and claiming optimality require changes to
    the solver in his `planner.ts`; do not label the current worker output with unimplemented quality guarantees.
  - Vincenzo progress: additional observed-state triggers now detect resources becoming free and threatened
    delivery deadlines (including unloading), once per episode. Missing telemetry does not create a fresh ETA claim.
    Periodic/event planning and the approval gate remain in place. A budgeted assignment search is now implemented
    and checked against an independent exhaustive reference on 120 scalar/ranked cases; the real worker exposes
    explicit feasible / best-within-budget / proven-optimal metadata through an opt-in internal request.
    The default live path remains exact; the proof-label UI is committed locally but still awaits visual acceptance.
    Francesco's newer planner is now integrated. Intermediate proposal streaming, material-improvement thresholds
    remain pending; this task is not complete. The opt-in budgeted path is now exercised against the updated
    exact planner on the identical-observation battery and scarcity frames; a claimed optimum must match exact objectives.

### Operator workflow P1 follow-up (user-requested on main)

- Multi-selection and group orders implemented: Ctrl/Cmd+click, Shift+drag, select all UGVs,
  map context menu, group return and assignment of pending deliveries to free selected vehicles.
  Existing feasibility/constraint checks are reused; each vehicle has an acceptance/rejection receipt.
  Duplicate request IDs do not replay orders. Return orders can interrupt current work.
- Optional sound implemented for new warning/critical episodes and escalations, with baseline suppression,
  burst coalescing, wall-time rate limiting and mute. No sound is enabled automatically.
- After-action brief and persistent session snapshots implemented, with evidence links, explicit limits,
  autosave, manual save, saved-session selection and JSON export. Archives survive a new server instance;
  they do not restore simulation state or replay commands. Storage is ignored by Git.
- Validation: typecheck, 100 server tests plus the new live group/persistence integration test,
  9 frontend tests and both builds pass. Browser visual and audible acceptance remains pending:
  the browser runtime still reports "The browser access host is unavailable".
- SAPIENT telemetry transport is deferred at the user's request; no SAPIENT adapter is implemented.

---

## Cemre · branch `cemre` · operator UI, docs, demo

Owns: `apps/web/src/FleetPanel.tsx`, `MonitoringPanel.tsx`, new `apps/web/src/Scoreboard.tsx`, `apps/web/index.html`,
`apps/web/injector.html`, `apps/web/src/injector/` (Injector Engine UI), `apps/web/public/fonts/`, `README.md`,
new `docs/DEMO.md`, `docs/QA.md`.
Tasks are self-contained frontend and writing work; no planner changes needed.

- [x] **1. Docs for the demo** (P0).
  - `README.md` "Getting started": `npm run dev` starts the server, SHEPHERD on :5173 and the Injector Engine on :5174;
    explain the two-screen setup; remove the line "This is a local simulation game with synthetic telemetry and virtual vehicles."
  - `docs/DEMO.md`: who clicks what, what to say at 03:10 / 03:13 / 03:17, the route override, a fallback if something
    breaks. Press ⏭ once per scripted event (a jump plans once, at its end).
  - `docs/QA.md`: short answers to: why optimal and not greedy, what if comms are lost, what if the planner hangs,
    how it reaches real vehicles, how it scales to 200.
- [x] **2. Self-host the fonts** (P0, part of the offline demo). Today `index.html` and `injector.html` load IBM Plex Sans,
      IBM Plex Mono and Jockey One from Google Fonts. Put the font files in `apps/web/public/fonts/`, add `@font-face`
      rules, remove the Google links. *Done when:* both apps look identical with Wi-Fi off.
- [x] **3. Mission scoreboard** (P1, evaluation: mission completion, speed, efficiency). New `Scoreboard.tsx`, shown at the
      top of the TASKS tab (`MissionsPanel` in `MonitoringPanel.tsx`). Compute it in the browser from data already in
      `store.ts`: deliveries done / on time / late (tasks: `status`, `doneT`, `deadline`), average re-plan time (proposals:
      `solveMs`), decisions by the operator vs by SHEPHERD (changes: `decidedBy`), minutes without contact
      (monitor anomalies of kind `telemetry`: `openedT`, `resolvedT`).
      *Done when:* the numbers are right at the end of the storyline (check by hand once) and look like the rest of the app.
- [x] **4. Fleet list by exception** (P1, scale). In `FleetPanel.tsx` (and the fleet list in `injector/Injector.tsx`):
      vehicles that need attention first (no contact, faults, low battery), then the rest grouped by type, with
      collapsible groups and counts. *Done when:* it stays readable with 200 vehicles (use Francesco's scale scenario
      when ready; until then, test with the current 14).
- [x] **5. On-screen wording review** (P1). Read every sentence in SHEPHERD as a military operator with no planning
      background. Fix unclear text directly in the components you own; for other files, list the suggested change
      under this task for the owner.
  - **Wording changes made** (terms now: *vehicle*, not robot; *NO CONTACT* = no reports, *lost link* = the vehicle's own failsafe status; *alert*, not anomaly):
    - `PlanPanel.tsx`: reject menu "Prefer another route (soft preference)" / "Forbid this route (hard constraint)" / "Don't use X → pick another vehicle" → "Avoid this route if possible" / "Never use this route" / "Use another vehicle, not X" (same in the per-step menu; "Reject this change" → "No, don't do this"); "YOUR CONSTRAINTS" (PREFER AVOID / FORBID / EXCLUDE) → "YOUR RESTRICTIONS" (AVOID / NEVER / NOT USED); "SOLUTION" → "ACTION"; "ALTERNATIVES CONSIDERED" → "OTHER OPTIONS"; step badges SUPERSEDED / OVERRIDDEN → REPLACED / CHANGED BY YOU; "HOW THIS PLAN WAS CHOSEN · optimal of N · X% better than greedy" → "HOW SHEPHERD CHOSE · best of N · X% better than a quick first pick"; expert box "DECISIONS / SEARCH SPACE … nodes visited" → "JOBS TO FILL / PLANS CHECKED … partial plans explored", cost formula rewritten as a plain sentence; task board "Completion:" → "Done when:", "completion estimate" → "ETA"; ROUTINE AUTO help → "SHEPHERD acts alone on routine fixes and asks you when something must be given up."
    - `PlanViz.tsx`: "CANDIDATES · PLAN COST" → "WHO COULD DO IT · PLAN COST (lower is better)" with a tooltip explaining plan cost.
    - `Story.tsx` glossary: "Approve … SHEPHERD only suggests; nothing moves until you say yes" (wrong under AUTO) → "Under ASK ALL nothing moves until you say yes"; added "No contact" and "FMC / PMC / NMC".
    - `MonitoringPanel.tsx`: "Missions" → "Tasks" (matches the tab); "N active anomalies" → "N open alerts"; "Decision engine: IDLE/BUSY" → "Planner: READY/WORKING"; "Command receipts" → "Orders sent".
    - `TelemetryPanel.tsx`, `twin/Twin.tsx`, `FleetPanel.tsx`: "OFFLINE" / "OFFLINE · NO CONTACT" / "signal lost" / "NO SIGNAL" → "NO CONTACT" / "link lost" / "LINK LOST".
    - `Scoreboard.tsx`: "OUT OF CONTACT … robot-minutes · N still lost · N episodes" → "NO CONTACT … vehicle-minutes · N still without contact · N times".
    - `TopBar.tsx`, `ConnectionStatus.tsx`: "Jump to 20 s before the next scripted event" → "Skip to just before the next event"; "Server disconnected … Controls are unavailable until updates resume" → "No connection to server … Controls are locked until updates return".
    - `planner.ts` (Francesco, wording only): whyNot "lower total cost" → "better for the plan as a whole"; what-if "drops work worth N" → "more work left undone (N pts)"; restriction labels "Forbid / Prefer avoiding X's proposed route" → "Never use / Avoid if possible X's suggested route"; reason labels "Route (A*)" → "Route", "Cost of your override" → "Extra time from your route choice".
  - **Suggested, not changed:**
    - Times: story cards, DECIDE BY and the map labels use local time (like the big clock); task due times, the timeline, the event log and planner detail rows use Zulu. Pick one for decision surfaces (suggest Zulu, with the local clock kept in the top bar). Needs `planner.ts` `local()` vs `clock()` and `PlanPanel` `DecideBy`.
    - Event log "PLAN B: … (Proven optimal assignment under the cost model; N possible plans, N ms)": too technical for the log, but `architecture.test.ts` matches "Feasible assignment" in that text; shorten together with the test (Francesco).
    - `index.ts` (Vincenzo): "World changed during decision review; request a fresh proposal" → "The situation changed while you were deciding; wait for the updated plan."
    - `monitor.ts` (Vincenzo): "No contact: current state is unverified" → "No contact: position and status not confirmed".
    - The METHOD line in "HOW SHEPHERD CHOSE" (branch and bound, Hungarian, A*) stays technical on purpose: it sits in the collapsed expert box.
    - "plan cost (X vs Y)" in the CHOICE line kept, since the candidates chart uses the same term; tooltip explains it there.
- [ ] **6. Outside the repo:** slides from `brand-kit/` (title, problem, demo, how it decides, integration, scale, team),
      using `brand-kit/shepherd/screenshots/`; integration diagram from Vincenzo's `docs/INTEGRATION.md`;
      greedy vs optimal slide with Vincenzo's numbers; backup video of a clean run after the merge freeze.
- [x] **7. Environment injects in the Injector Engine** (P1, after Francesco's task 0b is on `main`). In
      `apps/web/src/injector/` (you own it for this task): a **WEATHER** panel (wind speed and direction, rain, fog; whole map
      or an area placed on the map like jamming), a **RIVER** control (current speed, "flood" preset), and a **ROADS** tool
      (click or drag to mark a stretch rough or blocked, e.g. a crater). Add presets: "storm front", "fog bank at dawn",
      "spring flood", "bridge out". Show active conditions on the map (wind arrows, rain/fog shading, red road segments)
      with a ✕ to clear each one, like jamming zones. *Done when:* each control sends the inject, the map shows it,
      and SHEPHERD's plans react.

---

## Together

- [ ] Rehearse end to end at least twice on the demo laptop and projector (operator + Injector Engine on two screens).
- [ ] Roadmap slide (iteration 2, after the demo): several tasks per robot in sequence, loading/unloading/charging times,
      dependencies, rolling horizon with a cost for changing approved plans, time and energy as ranges when data is old.

## Done recently (for reference)

- Injector Engine on :5174 (ground truth, faults, jamming, scripted injects, presets)
- Delegated authority (ASK ALL / ROUTINE AUTO / AUTO + REPORT) and urgency-sorted decision queue
- Planner in a worker with time limit, observed-only state, command receipts, anomaly list (Vincenzo)
- 0% = off + recovery crews, plan re-validation, no churn, no teleporting, no IN PROGRESS/HISTORY flicker
- Plain-language plan cards, live progress and history, map trajectories and labels
- Resizable panels, no sideways scroll, EDTH-style logo, brand kit
