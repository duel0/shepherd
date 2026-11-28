# Multi-operator simulation and temporary vehicle loans

This is an opt-in local simulator mode. The existing single-operator demo remains
the default, including its authority levels and 03:10 storyline. No physical
vehicle command interface or authentication provider is added.

## Start the demo

In PowerShell, from the repository root:

```powershell
$env:SHEPHERD_MODE = 'multi-demo'
npm run dev
```

Open three tabs/windows on the same PC:

- Supervisor: <http://localhost:5173/?demo=supervisor>
- Operator A: <http://localhost:5173/?demo=operator-a>
- Operator B: <http://localhost:5173/?demo=operator-b>

Exercise control stays at <http://localhost:5174>. It connects as the instructor,
who alone may inject events, reset, change speed or seek in multi-demo mode.
The operator console's identity selector can also select instructor for clock
controls; truth injection tools remain in the Injector.

The multi-demo server binds to `127.0.0.1`; it is intended for simultaneous local
consoles. Restart with `SHEPHERD_MODE=single` (or unset it) to restore the default.
No scenario files or fleet profiles need changing.

## Operator workflow

All vehicles start unassigned and under supervisor control. In **Coordination →
Assignments**, the supervisor selects vehicles on the map, in the fleet or in
the roster, then assigns the selection to A/B. Initial missions attached to
those vehicles follow their assignment. New missions start under supervisor
responsibility and can be assigned separately in **Mission responsibility**.

Each vehicle shows owner and current controller in its fleet row and telemetry
header. **My vehicles** filters fleet/map to vehicles owned OR currently
controlled by the selected operator, including lent and received vehicles. The
default map remains shared observed information. Ownership is not ground truth;
operator telemetry retains the existing lost-contact behavior. Instructor truth
is not sent to operator/supervisor identities.

The planner still evaluates the full fleet. Suitable external options appear in
**SHEPHERD suggestions**. Review a suggestion in the request form, or manually
choose your P1/P2 mission and an external vehicle. Set maximum duration and a
reason. **Request and accept** records the borrower's consent to that version.
The owner reviews the displayed cost to their fleet and selects **Consent** or
**Reject**. The supervisor consents as owner of unassigned vehicles, but cannot
substitute for an assigned owner's consent.

No pending request reserves a vehicle. The server activates only after both
consents, a fresh worker assessment and final server checks. The first competing
request to acquire control invalidates the others. Request identifiers make
retries idempotent; reusing an identifier with different content is rejected.

While active, only the borrower may issue orders. Authorization is restricted to
the agreed mission, or safety return/recovery; queued follow-on missions and
re-lending are rejected. The owner still sees progress and can explicitly revoke
the loan. Owners, borrowers and supervisor can return control through the loan
panel. Changing permanent ownership requires returning an active loan first.

Return also occurs on observed mission completion/failure, mission interruption,
removal, or exercise-time expiry. **Return changes authority, not the physical
order**: it sends neither RTB nor hold, does not teleport, and does not resume
the old mission. Previously accepted movement may continue under the owner's
responsibility; ordinary onboard simulator safety behavior remains active.

## Eligibility and significant benefit

Loans serve existing P1/P2 delivery and search tasks using existing vehicle
capabilities. Relay loans support an urgent mission's assigned vehicle when its
observed contact is lost. Their end is tied to that beneficiary mission or the
agreed expiry. Other types remain visible/assignable but cannot execute an
unsupported mission; for example, current UAVs are not cargo UGVs.

The same assessment applies to manual and suggested loans. It uses existing
route, payload, energy/reserve, contact, weather, availability and constraint
checks. Existing stricter preemption rules remain, including delivery priority
gaps. Equal/higher-priority current work and active relay coverage are protected.
A queued job must be released before lending; immediate loans do not silently
promise availability after the current job.

A significant benefit is an urgent mission for which no owned compatible option
was found, or an urgent deadline that an owned option misses and the candidate
can meet. Relay benefit requires an urgent mission's assigned vehicle to have
lost contact. A small ETA reduction alone does not trigger a loan. A currently
healthy owned aircraft already conducting the search is not treated as an
unavailable fleet merely because the option generator avoids retasking it.

The lender's interrupted mission/priority and reserve loss are shown. A candidate
is rejected when it is the lender's only evaluated compatible/on-time resource
for a pending equal/higher-priority mission. Lower-priority interruptions require
explicit consent and replanning; their resumption/deadlines are not guaranteed.
Other open lender missions are disclosed. These are conservative checks on
evaluated options, not a proof of global future mission feasibility or a full
long-horizon fleet simulation. Estimates exclude human consent waiting time and
are recomputed before activation. Request duration must cover the estimated
mission execution time when known.

## Lifecycle, disconnection and dependencies

States: `requested`, `approved` (both consents, not yet transferred), `active`,
`rejected`, `cancelled`, `expired`, `stale`, `returned`. Each version records
parties, vehicle, mission, purpose, control/mission revisions, assessment,
reason, consent timestamps via audit, wall-clock request expiry and exercise-time
loan expiry. The default consent window is 120 seconds of real time. Override
with `SHEPHERD_LOAN_APPROVAL_MS`, bounded to 1–600 seconds. Active durations are
1–360 exercise minutes and pause with the exercise clock. Fast-forward processes
active loan expiry at the relevant chunk boundary.

Ownership/mission transfers invalidate affected pending requests. Semantic
assessment fingerprints bind consent to current work, health epochs, affected
lender missions and route constraints. Changed relevant conditions require fresh
requests/consent. A small position change alone does not invalidate every human
decision, but current feasibility/benefit are always checked before dispatch.

Disconnecting the last console of an operator withdraws their unsent decisions
and makes pending loans involving them stale. Active loans and accepted missions
continue, with responsibility visible to everyone. No automatic emergency
takeover occurs. Reconnection receives a fresh snapshot; old messages are not
replayed. WebSocket ping/pong detects silent disconnections. Reset starts a new
session, clears leases, grants/consents/request caches, and returns to the initial
unassigned roster. Old reviews remain saved by the existing after-action store.

Multi-demo uses **ASK ALL** throughout. `Issue.changeIds` remains a grouping,
not a dependency declaration. `Change.dependsOn` explicitly describes a required
confirmed command or completed observed effect. The worker marks a delivery's
planned supporting relay as an observed-effect prerequisite. Other independent
steps, such as safety RTB, can proceed with their own controller's approval.
The server records per-action consents and schedules only ready actions. The UI
shows recorded consent and unmet prerequisites. “Approve all” applies to the
actor's own eligible actions, never another operator's fleet. It cannot substitute
for a loan's bilateral consent.

Control revisions invalidate old-controller decisions even if control later
returns to the same operator. Main-thread dispatch rechecks permissions and world
mutation; deferred simulator queue activation checks its original controller and
mission grants again. Worker failure cannot itself transfer control. Unknown or
rejected execution is not counted as mission completion. These are local game
coordination rules, not a distributed transaction protocol for physical vehicles.

## Architecture and protocol

| Module | Responsibility |
|---|---|
| `packages/shared/src/coordination.ts` | Roster, control, mission, loan, assessment, audit and message types |
| `apps/server/src/coordination.ts` | Authoritative ownership/control, bilateral consent, lifecycle, idempotency and audit |
| `coordination-approvals.ts` | Scoped per-action consent, prerequisites, stale/disconnected decision removal |
| `planner.ts` / `planner-worker.ts` | Loan assessments/suggestions using existing algorithms; no automatic multi-demo approval |
| `index.ts` | Connection-bound demo principal, role checks, final dispatch, reset and presence |
| `sim.ts` | Optional deferred-command authorization guard; absent in single mode |
| `apps/web/src/CoordinationPanel.tsx` | Supervisor assignments, loan forms/queue, audit and identity selection |

`init.identity` identifies the selected demo principal. `plan.coordination`
contains the roster, controls, mission responsibility, leases and audit;
`plan.loanSuggestions` contains evaluated candidates. WebSocket mutations are
`assign-control`, `assign-mission`, `request-loan`, `decide-loan`, all carrying
the exercise session, request ID, reason and relevant revision. Identity comes
from the server's connection context; payload actor fields do not grant rights.
Loan evaluations use internal worker messages, not client-supplied assessments.
No new command REST endpoint or dependencies are required.

Audit records actor, action, vehicle/mission, reason, from/to where relevant, and
real/exercise time. It is included in `/api/after-action` and saved review JSON.
It is an application audit for the simulator, not a tamper-proof security log.
Runtime ownership/leases remain in memory; a server restart resets the game.

## Demo identity versus product authentication

The query `?demo=operator-a` is an impersonation selector. Anyone with local
access can choose another role, including supervisor or instructor. Server
authorization protects consistency between selected roles, not real-world
identity. Do not expose this through a tunnel/proxy as an authenticated service.

A product requires verified login, server-managed roles/permissions, protected
sessions and transport, connection binding to the verified identity, protected
audit storage and a vehicle-adapter command/acknowledgment protocol. None of
those are represented as implemented by selectable demo IDs.

## Verification

Automated checks cover exclusive control, bilateral consent, concurrent requests,
idempotency, changed ownership, stale approvals, protected priorities, lender
urgent work, expiry, rejection/cancel/revocation, completion/interruption,
disconnection, deferred queue grants and action prerequisites. A real Node server
test connects A, B, supervisor and instructor simultaneously, requests/accepts a
search-aircraft loan, verifies exclusive command authority, reconnects, returns
without movement, checks saved audit and resets the exercise.

```powershell
npm run typecheck
npm test
npm run test:web
npm run build -w @shepherd/web
npm run build:injector -w @shepherd/web
```

127 server tests and 16 frontend tests passed, including the existing single-mode
storyline and 200-vehicle regressions. Multi-mode 200-vehicle interactive workload
has not been benchmarked. Browser visual QA was attempted but the browser access
host was unavailable; builds and WebSocket integration are not visual testing.

Manual rehearsal: open all three operator windows and Injector; pause, assign
HAWK-2 to B; inject a P1 search near the FSP and assign it to A. A requests HAWK-2,
B reviews/consents, and both inspect progress. Verify B's movement controls reject
orders during the loan. Test revocation, a second competing request, disconnect,
expiry while time runs, and reset. Repeat the original 03:10 demo in single mode.
