# SHEPHERD Jury Q&A

Short, direct answers for the live Q&A.

---

### 1. Why optimal (branch and bound) and not greedy?
Greedy assigns the highest-priority task to the cheapest free robot one at a time and never reconsiders. When robots differ in battery, capability, or position, taking the cheapest robot for Task A can steal the **only** robot capable of finishing Task B—leaving Task B unserved.

SHEPHERD uses **branch and bound** over all feasible vehicle–task combinations (including leaving a need unserved at a priority-weighted penalty), pruning branches with most-constrained-first ordering and an admissible lower bound. It returns the **exact lowest-cost plan** under the cost model in milliseconds at platoon/company scale, and every proposal displays its cost alongside the greedy baseline (`HOW THIS PLAN WAS CHOSEN`) so the advantage is measurable. (See [docs/ALGORITHMS.md](ALGORITHMS.md) §3.)

---

### 2. What if comms are lost?
- **Vehicle safety stays onboard:** When radio contact drops, UGVs immediately enter `lost-link` hold and UAVs execute their `bingo` / `lost-link` return-to-base failsafe—SHEPHERD never overrides vehicle-level safety.
- **No hidden ground truth:** The planner and operator UI see only `Vehicle.report` (the last received telemetry). Disconnected vehicles freeze at their last known position, are flagged `NO CONTACT` / `UNKNOWN`, and raise a critical telemetry anomaly in `MONITOR`. Missing telemetry never resolves an anomaly or confirms task completion.
- **Automated relay recovery:** SHEPHERD groups nearby link losses (20 s debounce) and proposes re-tasking a relay-capable drone (e.g., `HAWK-2`) to restore radio coverage—subject to operator approval.

---

### 3. What if the planner hangs?
Planning runs off the main server loop inside an isolated Node `Worker` (`PlannerHost` in `apps/server/src/planner-host.ts`) with a **5-second hard timeout**:
- While the worker computes, the 10 Hz simulation/telemetry loop, WebSocket broadcasts, and independent `Monitor` continue without blocking.
- If a solver call exceeds 5 s or crashes, the worker is terminated, `MONITOR` surfaces `Decision engine: ERROR` with a **`Restart decision engine`** button, and approved decision history plus operator constraints are restored from a checkpoint. Sent commands are never replayed.

---

### 4. How does it reach real vehicles?
SHEPHERD separates **planning** (worker returning bounded command intents) from **validation and dispatch** (`executeBatch` checks feasibility, conflicts, and energy margins before issuing commands, and tracks execution state: `approved` → `sent` → `confirmed` → `completed` / `failed` / `unknown`).

Today's simulation adapter can be swapped or paired with standard C2 and autopilot adapters without changing the planner or operator workflow:
- **Vehicles:** MAVLink 2 (PX4 / ArduPilot), ROS 2 (`rosbridge` / Nav2), and STANAG 4586 for military UAS ground control stations.
- **Tactical C2:** Cursor-on-Target (CoT) XML over UDP/TCP for ATAK / WinTAK situational awareness, plus a schema-validated JSON/WebSocket API.
- **Human control boundary:** Proposals travel up to SHEPHERD; only operator-approved (or pre-authorized) commands pass down through the adapter.

---

### 5. How does it scale to 200 vehicles?
Three layers scale together so operator workload stays roughly flat as the fleet grows 16×:
1. **Planner:** Re-plans are event-driven (with 20 s periodic checks) and scoped to active needs; road routes can be cached and distant/ineligible vehicles pruned, and at brigade scale exact branch-and-bound transitions to spatial clustering plus polynomial assignment (Hungarian) or decentralized auction methods ([docs/ALGORITHMS.md](ALGORITHMS.md) §3c).
2. **Operator workflow:** Delegated authority (`ASK ALL` → `ROUTINE AUTO` → `AUTO + REPORT`), urgency-sorted decision queues, and management-by-exception fleet grouping surface only vehicles and trade-offs that need human judgment.
3. **Frontend rendering:** MapLibre + deck.gl WebGL layers, per-vehicle change updates, and summary tabs (`TASKS` scoreboard, `MONITOR` anomaly list) keep the UI responsive at 200 vehicles.
