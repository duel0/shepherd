# SHEPHERD runtime architecture

SHEPHERD is a local simulation game. Virtual vehicles, sensor readings, events and
commands are synthetic; there is no physical vehicle adapter. A read-only CoT
exporter and JSON/WebSocket API provide external situation feeds; see
[INTEGRATION.md](INTEGRATION.md) for setup, contracts and acceptance status.

## State ownership

The optional [Scenario Builder](SCENARIO_BUILDER.md) holds drafts and proposals
outside the active simulation. Its server service has no command authority;
providers return structured data and the server validates/assembles saved JSON.
Only an explicit normal reset loads a saved version. The builder uses local,
session-bound HTTP requests; SDK sessions are independent of planning workers.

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
The final fast-forward snapshot includes recent visible events and advances the
server's event-delivery cursor, so those events are not appended again as deltas.
Per-client cursors also prevent a newly connected client from appending events
already present in its initialization while other clients still await the delta.

## Authorization and execution

The opt-in [multi-operator simulator](MULTI_OPERATOR.md) adds connection-scoped
demo principals, an authoritative ownership/loan registry and per-action consent.
The central planning worker evaluates candidate loans; only the main server can
transfer control after bilateral consent and fresh checks. Control revisions and
queued-job grants prevent old controllers from issuing deferred commands. This
mode forces ASK ALL and is loopback-only; the default single-operator path remains.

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
The completed relay step records that contact restoration was verified earlier.
If a supported contact is subsequently lost, its history says so explicitly;
the independent monitor tracks the new loss. A completed receipt must never be
paired with wording that says restoration has not yet been verified.

For simulated deliveries planned beyond radio coverage, the proposal explains the
expected loss of contact. Approval carries the trip-specific `continueOnLostLink`
flag through the planning worker and command batch. Generating a proposal alone
cannot change the authoritative vehicle. An approved simulated ground vehicle can
continue its route without contact; its progress remains unverified until reports
resume. This is simulator behavior, not a change to any physical autopilot failsafe.

## Offline geographic assets

Both frontends use `apps/web/public/maps/style.json` and the bundled
`corridor.pmtiles`. This simplified vector basemap contains the repository's OSM
road graph, waterways and border, without external sprites or glyphs. Mission
sites and labels remain in the existing application overlays. It does not include
the online CARTO basemap's land cover, buildings or settlement labels.

`terrain.pmtiles` contains existing Terrarium DEM pixels at z12 and generated
overview levels z6–11. Maps overzoom the stored detail; they do not fetch missing
detail from the Internet. Rebuild both archives with `npm run build:maps` after
changing geographic data. The builder makes no network requests and the archives
are included in both frontend builds. Attribution is embedded in the style and
archive metadata. Outside the corridor the basemap has no guaranteed coverage;
uncovered pixels in partially covered terrain overview tiles use a neutral 180 m.

The simulated camera uses local vector terrain by default, rather than pretending
to show offline satellite imagery. Set `VITE_ONLINE_IMAGERY=true` explicitly to
enable Esri imagery; that option requires Internet access. Both HTML entry points
now use Cemre's bundled fonts, without Google Fonts requests. A fresh-cache browser rehearsal with external
network requests blocked remains required; automated archive decoding does not
replace it.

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

Simulation state and planner checkpoints live in memory. Restarting the server
resets the game. After-action snapshots are persisted separately every five
seconds, before reset and on graceful shutdown; see INTEGRATION.md. Saved reviews
are read-only and cannot restore the simulation or replay commands.
The game's radio, energy and travel models remain simplified; they are not
physical or operational validation.
