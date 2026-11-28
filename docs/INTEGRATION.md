# SHEPHERD integration

## What works today

The server runs simulated vehicles. Its JSON/WebSocket interface and optional
read-only Cursor-on-Target (CoT) exporter use the operator's **observed picture**.
Neither exports hidden simulation movement, health or task completion.

The CoT encoder, UDP/TCP transports, live server wiring and example client have
automated loopback tests. **Rendering in ATAK/WinTAK has not yet been verified.**
MAVLink and STANAG 4586 vehicle adapters are target architecture, not implemented
interfaces or a claim of interoperability certification.

## Logical interface architecture

```mermaid
classDiagram
    direction LR
    class Operator {
        <<actor>>
        reviewProposal()
        authorizeChange()
    }
    class SHEPHERD {
        <<implemented>>
        observedFleetPicture
        independentMonitor
        planningWorker
        approvalAndPreflight
        commandReceipts
    }
    class JSONWebSocketAPI {
        <<implemented>>
        readObservedState()
        submitSessionBoundDecision()
    }
    class CoTExporter {
        <<implemented_read_only>>
        observedVehicleTracks
        acceptedApprovedRoutes
        publishUDP()
        publishTCP()
    }
    class TAKClient {
        <<external_acceptance_pending>>
        displayTracksAndRoutes()
    }
    class Simulator {
        <<implemented>>
        syntheticTelemetry
        synchronousCommandAcceptance
    }
    class VehicleGateway {
        <<planned>>
        normalizeTelemetry()
        translateApprovedCommands()
        reportAcknowledgements()
    }
    class VehicleAutonomy {
        <<external_planned>>
        executeMission()
        enforceOnboardSafety()
    }
    Operator --> JSONWebSocketAPI : reviews and decides
    JSONWebSocketAPI --> SHEPHERD : validated client messages
    SHEPHERD --> CoTExporter : observed state and accepted routes
    CoTExporter --> TAKClient : CoT XML over UDP or TCP
    SHEPHERD --> Simulator : current command path
    Simulator --> SHEPHERD : received observations
    SHEPHERD ..> VehicleGateway : future command path
    VehicleGateway ..> SHEPHERD : future telemetry and receipts
    VehicleGateway ..> VehicleAutonomy : MAVLink or platform-specific interface
```

CoT is a display feed: receiving a TAK track never authorizes a command.
The simulator currently accepts a validated batch synchronously. A future
gateway must distinguish operator approval, dispatch, vehicle acceptance and
observed completion; it cannot inherit the simulator's atomic-batch assumption.

## JSON read API

Default server: `http://127.0.0.1:8787`. All responses are JSON. Positions are
`[longitude, latitude]` in WGS84 degrees; mission times and deadlines are seconds
since the scenario start, speed is a simulation-time multiplier, energy is 0–1.

| Endpoint | Response fields |
|---|---|
| `GET /api/health` | `ok`, `session`, `t`, vehicle count, planner status |
| `GET /api/state` | `schema: shepherd.state/v1`, `session`, `t`, `speed`, observed `vehicles`, `plan`, `monitor` |
| `GET /api/fleet` | `session`, `t`, observed `vehicles` |
| `GET /api/plan` | `session`, `t`, `plan` (tasks, proposals, constraints, zones, next script time, authority) |
| `GET /api/tasks` | `session`, `t`, observed `tasks` |
| `GET /api/integration` | CoT configuration/status, counters and latest transport error |
| `GET /api/after-action` | Session-local timeline, archived proposals/tasks, monitor and summary; schema `shepherd.after-action/v1` |

Use `/api/state` when a coherent read is needed; separate requests may span
simulation updates. Planning is asynchronous, so a proposal may precede the
latest observation. Dispatch always rechecks feasibility. Planned ETAs are not
completion evidence. A disconnected vehicle's fields retain their last received
values; inspect `contact` and `lastContact` before treating them as current.

The after-action endpoint retains visible events, proposed plans, decisions,
execution transitions and observed task updates beyond the live client's short
history window. Entries carry mission time `t` and observation time `recordedT`;
an execution transition is placed when its changed status was received. Raw
operator log events and structured decision transitions are separate record kinds
and can be filtered by the renderer. Hidden simulation events are excluded.

Retention defaults to 10,000 entries and 1,000 full proposals; dropped-record
counts are explicit. Summary proposal/approval counts cover retained proposals.
The live archive remains session-local. Snapshot copies are saved to
`data/reviews/<session>.json` every five seconds, before reset and on graceful
shutdown. `SHEPHERD_REVIEW_DIR` overrides the directory. Writes are serialized and
use a temporary file plus rename; an abrupt process termination may lose updates
since the last successful save. Files are ignored by Git. Retention limits still
apply: persistence does not recover already-dropped records. Saved sessions are
read-only and never restore simulation state or replay orders.

`POST /api/after-action/save` with `{ "session": "<current-session>" } saves an
explicit snapshot; a stale session returns 409. `GET /api/reviews` lists the 100
most recently modified saved sessions and the latest autosave error.
`GET /api/reviews/:session` reads a saved snapshot. File storage failures surface
in the API/UI. The snapshot includes a deterministic `brief`: observed completion
counts, late/overdue deliveries, failed execution updates, rejected group orders
and open alerts. Findings link to retained record IDs when available and state
their limits; they do not claim operator fault or infer causes from missing data.

The live review endpoint is read-only and
does not change simulation time. In TASKS, open **Review the night** for the
chronological timeline, report/plan/decision/order/task filters and a scoreboard
computed from the retained archive. The panel polls every five seconds while
open, paginates records and discards replies from an earlier reset session.
Retention losses are shown explicitly. Browser verification remains pending.

## WebSocket protocol and decisions

Connect to `ws://127.0.0.1:8787/ws` for the operator picture. The separate exercise
control connection `/ws?role=instructor` also receives synthetic ground truth;
the role parameter is not authentication.

Every server message has `session` and an increasing `seq`. Sequence gaps are
normal because some messages go to a single client. Discard wrong-session,
duplicate and out-of-order updates. An `init` replaces the client's snapshot;
it is sent at connection, reset and after fast-forward. Reset changes session.

| Message | Main content |
|---|---|
| `init` | Scenario metadata, sites, routes, waterways, last 50 visible events, graphics, plan, clock, vehicles, monitor |
| `tick` | `t`, `speed`, observed `vehicles`; 10 Hz, including while paused |
| `plan` | Complete `plan` snapshot |
| `routes` | Observed route geometry keyed by vehicle |
| `events` | Newly visible events to append; hidden simulation events are excluded |
| `monitor` | Anomaly lifecycle and planner status |
| `error` | Human-readable `message`; no success should be inferred |

Send a decision only after initialization and a fresh tick. Include the current
session on **every** command. For example:

```json
{"type":"decide","session":"<current-session>","proposalId":"P1","changeId":"P1-1","action":"approve"}
```

Supported review messages:

- `group-command`: `requestId`, unique `vehicles` (1–200), `action` (`rtb` or
  `assign`), and selected pending delivery IDs in `tasks` for assignment. This is
  an explicit operator order. The worker uses existing planner feasibility,
  route restrictions and energy checks on received observations. Assignment uses
  free selected cargo vehicles, one delivery per vehicle, in priority/deadline
  order; it is not a new globally optimal multi-task solver. It does not transfer
  assigned deliveries. Return orders may interrupt existing work. Surface-vessel
  return routing is currently rejected with a reason.
- `group-result` is a server message with the matching `requestId`, per-vehicle
  `confirmed`/`rejected` outcomes and `unassignedTasks`. Group dispatch is partial:
  unavailable vehicles do not block valid orders to others. `confirmed` means
  simulator acceptance, not observed completion. The server deduplicates the last
  500 request IDs within the session; reconnect never resends orders automatically.
  Pending suggestions affected by manual orders are superseded and replanned.
  An accepted group order marks unfinished earlier approved work as `interrupted`,
  with a neutral history badge. This transition follows the dispatch receipt;
  a rejected replacement leaves the prior order active. Already observed
  completions remain completed. Pending replacement calculation cannot establish
  either interruption or task completion.

The live plan's `groupOrders` counts retained per-vehicle confirmed/rejected
operator orders. Review summaries expose `operatorGroupOrders`,
`operatorGroupAccepted` and `operatorGroupRejected`; `approvedByOperator` includes
accepted group orders alongside approved proposal changes. The scoreboard counts
both accepted and rejected group outcomes as operator decisions, without counting
them again as proposal decisions. Repeated receipts are not counted twice.

- `decide`: `proposalId`, `changeId`, `action` (`approve` / `reject`), optional
  `override` (`avoid-route`, `block-route`, `exclude-vehicle`) or `alternative` vehicle ID.
- `decide-issue`: `proposalId`, `issueId`, `action`, optional `override`.
- `approve-all`: `proposalId`.
- `remove-constraint`: `id`.
- `acknowledge-anomaly`: `id`.
- `retry-planner`: retry after a planner failure.
- `set-authority`: `level` (`ask-all`, `routine`, `auto`); changes delegated policy.

Worker startup and request-cloning failures reject the job without leaving the
host stuck busy. A malformed reply envelope, malformed event list or unsupported
command kind fails the worker job before replacing the last good checkpoint.
Wrong request IDs cannot settle the active request. Recovery uses the preserved
checkpoint and the current observed frame; it does not replay old command intents.
These are internal protocol checks; command feasibility is still rechecked by the
dispatcher, and external client commands still pass the client schema.

Exercise controls (`setSpeed`, `seek`, `reset`, `inject`, `fire-script`) are defined
in `apps/server/src/client-schema.ts`. They are not vehicle-adapter commands.
This demo has no authentication, authorization roles or TLS; those are deployment
work, not properties supplied by the session ID.

Observe the resulting plan's change status, `execution` and `progress`. No separate
success acknowledgement is sent for receipt of a client message. An approved
change can still fail preflight. `confirmed` means the simulator accepted the
command; `completed` requires an observed effect. Never queue commands for replay
after reconnect or reset.

In addition to simulation events and periodic checks, the server requests
replanning when a received vehicle report becomes free for reassessment or an
observed delivery ETA plus the two-minute unload phase exceeds its deadline.
Unassigned deliveries also trigger within 60 seconds of their deadline. These
triggers are coalesced per episode and never authorize action. Missing telemetry
does not support a fresh ETA claim. Material-cost improvement thresholds are
not implemented by these checks.

The worker also supports an **opt-in internal** `searchBudget` with `milliseconds`
and optional `maxNodes`. It builds a greedy feasible incumbent, then improves it
within that budget. Returned search metadata distinguishes `feasible`,
`best-within-budget` and `proven-optimal`; the proof concerns one assignment under
the current cost model. `firstFeasibleMs` measures incumbent construction;
`searchMs` includes construction and improvement. Candidate generation/routing
precede this search, and the outer worker timeout still covers the whole job.

The default server does not supply a budget, so its live path remains exact.
No public WebSocket command enables the internal option. This prevents the old
frontend's unconditional optimum wording from mislabelling a budget-limited
result. The frontend now displays the returned quality in **Why this plan**; it requires
browser verification before commit/activation. Incumbents are improved inside the
worker; intermediate full proposals are not streamed to the operator.

`npm run evaluate:observed` compares priority-rule, greedy, cost-only, ranked
exact and ranked budgeted planning in fresh real workers, all receiving the same
serialized observed frame. Internal evaluation options are never accepted by the
WebSocket client schema. Reports include frame hashes and predicted objective
values. No comparison commands are dispatched. This is a decision comparison;
separate rollout reports measure mission outcomes. Cost-only represents the older
objective on the current vehicle model, not a replay of an historical engine.

Run the example client with Node 22+:

```powershell
node scripts/example-client.mjs
# After reviewing the current proposal, explicit mutation:
node scripts/example-client.mjs --approve P1
```

It reads the API, waits for a live WebSocket tick and closes. The default sends
no commands. Set `SHEPHERD_URL` to change the server URL.

## CoT / ATAK / WinTAK setup

The exporter is off by default. Configure the intended receiver before starting
the server, for example in PowerShell:

```powershell
$env:SHEPHERD_COT_URL = 'udp://127.0.0.1:4242'
npm.cmd run dev
```

For a phone, replace loopback with that phone's reachable IP and the port of its
configured CoT UDP input. Both devices must be on the same reachable network.
For a compatible XML TCP input use `tcp://<host>:<port>`. The exporter initiates
the connection, streams newline-separated XML, and retries connection setup on
later publish intervals. TLS and TAK Protocol protobuf negotiation are not built.
Configure the TAK client's input explicitly; a product's default port is not
assumed by SHEPHERD.

At approximately 1 Hz of wall time, including a paused scenario, the feed sends:

- Stable session-scoped vehicle UIDs, friendly ground/air/surface CoT types,
  callsigns, observed positions, and speed in m/s for vehicles in contact.
- Clearly marked **SIMULATED** remarks. Disconnected units are labelled as last
  known positions. Their observation timestamp and expiry do not advance merely
  because the exporter republishes them. Expiry is 60 seconds after observation.
- The latest approved, **confirmed** route per vehicle as a `b-m-r` route with
  waypoint/control-point links. Pending, failed, unconfirmed and finished routes
  are not refreshed. Replaced/finished routes expire at the receiver.

The simulation supplies MSL height without an ellipsoid conversion or validated
accuracy estimate, so CoT HAE/CE/LE use the unknown sentinel instead of false
precision. Exact platform glyphs and route rendering require receiver validation.

Each UDP event is one datagram. Oversized events (>60,000 bytes) are dropped,
counted and retried on future snapshots; route geometry is never silently
simplified into shortcut segments. UDP has no receipt guarantee. TCP has bounded
buffering; `sent` means handed to the transport, not displayed or accepted by TAK.
An unavailable receiver does not block simulation or monitoring.

Acceptance check on a real receiver, still pending:

1. Start with export enabled and configure the receiver's matching input.
2. Confirm all fleet callsigns, symbol dimensions and positions on the map.
3. Advance to 03:10; confirm proposed routes are absent until approved.
4. Approve; confirm the new route appears with the accepted geometry.
5. Inject radio loss; check LKP wording and eventual expiry without false updates.
6. Reset; check that new session UIDs appear and old tracks/routes expire.

## Future vehicle gateways

| Boundary | Required behavior | Current status |
|---|---|---|
| C2 situation feed | Observed tracks and accepted routes through CoT or JSON | Implemented; TAK rendering acceptance pending |
| MAVLink gateway | Normalize telemetry; translate approved task/route intents; correlate vehicle acknowledgements and observed effects | Not implemented; requires SITL acceptance before hardware |
| STANAG 4586 gateway | Integrate through a platform-specific interface with defined control authority and message mappings | Architecture only; compliance not demonstrated |
| Onboard autonomy | Retain vehicle-level lost-link behavior, geofences, collision avoidance and platform limits | Represented by simplified simulator behaviors; physical behavior not validated |

The supervisory approval gate remains in SHEPHERD. Gateways may reject commands
that violate platform limits. A transport connection or mission-upload receipt
must never bypass human authority or count as mission completion.

## Validation and references

`npm test` covers XML escaping, coordinates, LKP expiry, reset isolation, approved
route filtering, bounded UDP/TCP transport, live server export, read APIs and the
read-only example client. It also runs the 03:10 storyline through WebSocket,
the real worker and command batch, including a separate route-override test.

CoT route type and link attributes follow the public
[ATAK route implementation](https://github.com/deptofdefense/AndroidTacticalAssaultKit-CIV/blob/main/atak/ATAK/app/src/main/java/com/atakmap/android/routes/Route.java).
TAK XML versus protobuf negotiation is documented in the public
[TAK transport protocol](https://github.com/deptofdefense/AndroidTacticalAssaultKit-CIV/blob/main/commoncommo/core/impl/protobuf/protocol.txt).
These references define format expectations; loopback tests do not establish
end-to-end ATAK/WinTAK interoperability.
