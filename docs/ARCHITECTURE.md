# Game runtime architecture

SHEPHERD is a local simulation game. Virtual vehicles, sensor readings, events and
commands are synthetic; there is no physical vehicle adapter.

## State ownership

The main server owns the authoritative `Simulation`, the clock, commands and the
independent `Monitor`. `Vehicle.state` is simulation truth. `Vehicle.report`, the
captured mode and the captured health metadata form the observed picture. While a
vehicle is out of contact, that picture stays frozen apart from the contact flag.
Task results are retained at their last observed state until contact permits a
fresh observation. Planned routes and completion estimates are separate from
these observations; estimates are not completion confirmations.

`Simulation.observedFrame()` returns a detached, serializable snapshot. It excludes
hidden movement and unreported health changes. The planning worker loads this
snapshot into a mirror which is never advanced. The planner's existing algorithms
operate on that mirror rather than the authoritative game world. Coverage is only
updated when the simulated sensor data can be received. Simulation-only events
from disconnected vehicles are excluded from the player's event stream.

## Monitoring and planning

The main loop broadcasts snapshots at 10 Hz, including when the clock is paused.
Monitoring runs independently of planning. Anomalies have stable episode IDs,
open/acknowledged/in-progress/resolved states and timestamps. Accepted commands
mark the affected vehicle's existing anomalies in progress. Acknowledgment or rejection of a
proposal cannot resolve an anomaly. Escalating severity reopens an acknowledged
anomaly. Resolution requires a received observation; missing data is not recovery.

Planning is event driven with a periodic check every 20 simulation seconds. A
worker thread executes calculations. At most one job runs at a time; new triggers
are coalesced and decisions are bounded in a queue. Observation refreshes run at
approximately 500 ms real-time intervals. The UI exposes idle/busy/error status.
If a job exceeds 5 seconds, its worker is terminated; monitoring and observed task
updates continue. The player can restart the engine from MONITOR. A checkpoint
preserves decision history and constraints; pending suggestions are superseded
and regenerated. Sent commands are not replayed after recovery. A missing receipt
is shown as unknown, never silently treated as success.

Fast-forward yields to the event loop between chunks. Its final observed state
is evaluated by the planner; intermediate proposals are not generated during the
jump. Reset starts a new session and discards results from the previous worker.

## Authorization and execution

Approval uses current observed data to recheck feasibility, constraints and
resource availability, including alternate vehicle choices. An issue or complete
proposal is checked before its steps execute in the mirror. The worker returns
command intents, never direct writes to the authoritative world.

The server checks the complete batch before applying any command. Changed world
inputs, duplicate resources, unavailable vehicles and invalid delivery routes or
energy margins reject the batch. The local simulator accepts commands
synchronously after this check; this is a game transaction, not a distributed
transaction with external vehicles.

Execution state is separate from approval: approved, sent, confirmed, completed,
failed or unknown. Confirmed means the simulator accepted the batch; completed
requires an observed effect. Telemetry loss makes progress unverified. Completed
one-off actions retain their verified result; continuous relay effects continue
to be checked against the supported vehicles' received contact states.

Delivery deadlines refer to completion, including the two-minute unload phase.
The task view distinguishes loading, unloading and estimated completion. Route
preferences apply a cost penalty; route prohibitions exclude the selected road
edges. Both are visible and removable. A hard prohibition may make a task
infeasible, which is preferable to silently ignoring it.

## Wire protocol and frontend

Server messages carry a session ID and a monotonically increasing sequence.
Initialization includes clock, speed, vehicles, plans and monitoring state.
Clients discard duplicate, out-of-order and wrong-session updates. Commands carry
the current session and are validated with a runtime schema. Server errors are
visible in a dismissible banner. The reconnecting client does not queue commands.

Transport freshness uses elapsed real time, independently of simulation speed.
After 5 seconds without a tick a global banner marks data stale. After 10 seconds
the client closes the connection and retries. Views preserve the selected panel
when a proposal arrives. MONITOR, PLAN, VEHICLE and TASKS provide separate views
of anomalies, decisions, observations and task completion.

## Validation

Run `npm run typecheck`, `npm test`, `npm run test:web` and
`npm run build -w @shepherd/web`. Architecture regression tests cover hidden-state
isolation, detached snapshots, anomaly lifecycle, batch preflight, worker timeout
with a responsive main loop, real worker requests and receipts, telemetry loss,
checkpoint recovery without replay, hard constraints and invalid client inputs.
Frontend tests cover freshness, snapshot initialization, session and sequence
handling, preserved view selection and unverified progress.

State and checkpoints live in memory. Restarting the entire server resets the
game. The game's radio, energy and travel models remain simplified; they are not
physical or operational validation.
