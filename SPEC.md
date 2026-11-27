# SHEPHERD — Requirements & Specification

Draft of 2026-11-24. Living version: the shared Claude Doc; this file is the snapshot the team builds from.

## Overview

SHEPHERD is a web-based command-and-control assistant that lets one operator run a mixed fleet of 12 to 200 unmanned vehicles. It allocates tasks, detects trouble early, proposes a revised plan with reasons, and executes only what the operator approves.

**Pitch line:** "One operator. Twelve robots. Three crises in ten minutes. SHEPHERD replans in under a second, shows why, and never acts without a human."

- **Name:** SHEPHERD, for **S**upervised **H**uman-**E**nabled **P**lanning for **H**eterogeneous **E**xpeditionary **R**obotic **D**eployments. One operator guiding a mixed flock of robots.
- **Not a game:** the same software tasks simulated vehicles today and real ones through standard interfaces (MAVLink, ROS 2, TAK, STANAG 4586). The demo proves this with a vehicle running real autopilot firmware.
- **Context:** EDTH Berlin hackathon, challenge *Multi-Vehicle Task Allocation for a Single Human Operator* (see [README.md](README.md)). 2–3 developers, about 48 hours, live demo at the end.

## Goals and judging criteria

Every one of the nine judging criteria maps to something the jury can see on screen during one continuous demo.

| Criterion | How SHEPHERD shows it | Where in the demo |
| --- | --- | --- |
| Mission completion | Tasks completed and on time, live; projected completion of current plan vs proposed plan | KPI panel |
| Replanning speed | Solve time in ms printed on every proposal | Proposal card |
| Resource efficiency | Energy per delivery, km driven, idle vehicles, reserve margins | KPI panel |
| Human-control design | Approve / modify / reject per change; an override becomes a constraint the planner respects; nothing executes without approval except pre-authorized safety rules | Approval queue |
| Explainability | Each change shows its top reasons with numbers, the alternatives considered, and what happens if rejected | Proposal card, after-action review |
| Integration feasibility | A PX4/ArduPilot vehicle over MAVLink in the fleet, tracks on an ATAK phone, open JSON API | Integration beat |
| Scalability | One click from 12 to 50 to 200 vehicles; UI shifts to management by exception | Scale beat |
| Operational demand | The real Panzerbrigade 45 scenario on real Lithuanian terrain; operator workload metric | Storyline |
| Clarity of demonstration | Scripted 03:10 storyline, dedicated big-screen view, radio voice | Whole pitch |

**Non-goals**

- No physics-accurate dynamics. Vehicles use kinematic models with realistic speeds, loads and energy use.
- No weapons employment or targeting. Missions are logistics, reconnaissance, patrol and comms relay only.
- No real military data. Terrain and roads are public OpenStreetMap; unit positions are fictional.
- No security accreditation. The security design is described, not built.

## Operational scenario and storyline

The demo replays the challenge's 03:10 crisis on real Lithuanian terrain, scripted to the second, then hands control to live fault injection.

**Setting:** an approximately 40 km resupply corridor from a Forward Support Point (FSP) near Rūdninkai, south of Vilnius, via Šalčininkai to Eišiškės, running along the Belarus border. Rūdninkai is the planned home base of Panzerbrigade 45. The terrain mixes dense forest (cover, but ambush risk), river crossings and small roads, and jamming near the border is credible. Roads and elevation come from public OpenStreetMap data; all unit positions are fictional.

**Fleet** (scenario parameters, fictional but plausible):

| Callsign | Type | Role | Payload / sensor | Speed | Endurance |
| --- | --- | --- | --- | --- | --- |
| ROVER-1 to 5 | Tracked UGV | Resupply | Ammunition, water, batteries; about 750 kg | 15–20 km/h | About 50 km per charge |
| ROVER-6 | Tracked UGV | Spare at FSP | Empty, ready to load | 15–20 km/h | About 50 km per charge |
| HAWK-1 to 4 | VTOL UAV | Route reconnaissance | EO/IR camera | 60 km/h | About 90 min |
| RELAY-1, 2 | Multirotor drone | Radio relay | Mesh radio relay | 40 km/h | About 60 min on station |

**The 03:10 storyline** (local time; the UI also shows Zulu time and DTG):

| Time | Event | What SHEPHERD does | Operator |
| --- | --- | --- | --- |
| 02:50 | Night resupply under way: 5 UGVs on routes, UAVs scouting, relays orbiting | Monitors; everything green | Watches |
| 03:10 | ROVER-3 reports 18% battery at km 21, halfway to 2nd Company | Predicts it cannot finish and return; raises a critical alert with radio voice | Acknowledges |
| 03:13 | GNSS and radio jamming near the border: RELAY-2 loses ROVER-4 and ROVER-5 | Draws the jamming zone; links break on the map; position uncertainty grows; both UGVs hold (lost-link behaviour) | Acknowledges |
| 03:17 | A platoon requests urgent blood products and drone batteries for a casualty and a counter-drone team | Creates a priority 1 task | Confirms priority |
| 03:17 + under 1 s | — | Proposes plan B with 3 changes, each with reasons: (A) ROVER-3 returns, spare ROVER-6 takes over its load; (B) HAWK-2 switches from reconnaissance to relay to restore the link; (C) medical delivery goes first on route ALPHA, scouted 12 minutes ago | Reviews |
| 03:18 | — | Executes A and B | Approves A and B; overrides C: "ALPHA north section is under observation" |
| 03:18 + under 1 s | — | Re-plans around the override: medical delivery via route BRAVO, HAWK-3 scouts BRAVO ahead of the convoy; shows the ETA cost of the override | Approves |
| 03:20–03:50 | Time compressed (30×) | Link restored, supplies delivered, KPI summary | Watches |

## Operator workflow and human control

The operator supervises and decides; SHEPHERD proposes and executes. No vehicle's mission changes without approval, except for safety rules the operator authorized in advance.

```mermaid
flowchart LR
    M[Monitor fleet] --> E[Event detected] --> P[Propose plan diff] --> D{Operator decides}
    D -- override --> C[Add constraint]
    C -- re-plan --> P
    D -- approve or modify --> X[Execute commands]
    X -- vehicles acknowledge --> M
```

An override is not just a veto: it becomes a constraint, and the planner re-plans around it before the operator decides again.

- **Every proposal is a diff.** The map shows current routes solid and proposed routes as yellow ghosts, with ETA changes, energy margins and the cost of each change.
- **Decisions are per change:** approve, modify (drag a route or swap a vehicle, then let the planner re-check), or reject.
- **An override is a constraint, not just a veto.** "Avoid this area", "don't use ROVER-2", "keep this assignment", "deliver before 03:40". The planner honours it in every later plan until it expires or is lifted, and it stays visible on the map.
- **Pre-authorized rules (rules of autonomy):** for example, "a UGV under 10% battery may return to base on its own". Configurable per vehicle class and shown in a panel. Everything else waits for a human.
- **Vehicle safety stays on the vehicle.** Lost-link hold, geofence and collision avoidance are vehicle behaviours that SHEPHERD displays but never overrides.
- **Unanswered proposals escalate, never auto-execute.** After a set time they get louder (audio, wall banner), and the plan stays as it was.
- **Keyboard-first:** `A` approve, `M` modify, `R` reject, `J`/`K` next/previous change, `Space` to centre the map on the change.
- **Workload is measured:** decisions per minute and time to decide, shown in the KPI panel and the after-action review.

## Functional requirements

Thirty requirements across seven areas; the 19 marked Must are the demo-safe core, and everything else is cut first if time runs short.

| ID | Requirement | Priority |
| --- | --- | --- |
| SIM-1 | Simulated vehicles with type, capabilities, payload, position, energy, comms state and subsystem health, moving along the real road network (UGVs) or in the air (UAVs) at realistic speeds; telemetry at 10 Hz | Must |
| SIM-2 | Energy model: UGV use per km by load and terrain slope; UAV use per minute by cruise or hover; reserve needed to return home | Must |
| SIM-3 | Comms model: each vehicle linked to the FSP directly or through relays, with range limits; jamming zones degrade and break links; lost-link behaviour on the vehicle | Must |
| SIM-4 | GNSS degradation: position error grows inside jamming zones and shows as an uncertainty ellipse; line-of-sight checks against terrain | Should |
| SIM-5 | Time control (pause, 1×, 10×, 30×), seeded and deterministic runs, scripted event timeline | Must |
| SIM-6 | Telemetry realism: sensor noise, packet loss, latency, stale-data flags | Should |
| TSK-1 | Task types with completion conditions: Deliver (arrived and unloaded for 2 min), Route recon (every segment scouted within the last N min), Relay (link held for the required time), Patrol (all waypoints visited each cycle), Return and recharge | Must |
| TSK-2 | Priorities from P1 (life-saving) to P4 (routine), deadlines, and dependencies (a route is scouted before a convoy uses it) | Must |
| FLT-1 | Fault and event injection: battery drain, drive or motor failure, sensor failure, comms loss, GNSS loss, vehicle lost, new task, area declared under observation | Must |
| FLT-2 | Early detection: predict that a task will fail (for example, not enough energy to finish and return) before it happens | Must |
| ALC-1 | Allocation by capability, ETA from current position, energy including return reserve, comms coverage, priority and deadline | Must |
| ALC-2 | Incremental replanning on every event, preferring minimal disruption to vehicles already on task; output is a plan diff | Must |
| ALC-3 | Replan in under 500 ms at 12 vehicles and under 2 s at 200 vehicles (targets, measured live) | Must |
| ALC-4 | Operator constraints honoured: avoid area, pin assignment, exclude vehicle, forbid route, deadline; each with optional expiry | Must |
| ALC-5 | Risk-aware routing on the real road graph: penalize jamming zones, observed areas and unscouted segments | Must |
| ALC-6 | Up to two alternative plans with their trade-offs | Should |
| XPL-1 | For each change: what changes, the top three reasons with numbers, the alternatives considered, and what happens if it is rejected | Must |
| XPL-2 | Plain-language summary of each proposal written by an LLM, with a templated fallback that always works offline | Should |
| HMI-1 | Approval queue with approve / modify / reject per change and keyboard shortcuts | Must |
| HMI-2 | Plan diff on the map: current routes vs proposed ghost routes, ETA and energy deltas | Must |
| HMI-3 | Vehicle detail with a 3D twin (realistic model and X-ray hologram mode) and live telemetry; the failing subsystem is highlighted | Must |
| HMI-4 | Timeline (Gantt) of tasks per vehicle with a moving now-line and projected completion | Should |
| HMI-5 | Alerts by severity with distinct tones and a synthetic radio voice for key events | Should |
| HMI-6 | Typed or spoken operator orders ("avoid route ALPHA north") turned into a structured constraint and confirmed before applying | Could |
| AAR-1 | Event log of every event, proposal and decision; replay the mission with a timeline scrubber | Should |
| AAR-2 | KPI panel: tasks completed and on time, replan latency, energy per delivery, operator decisions per minute | Must |
| INT-1 | Open JSON scenario format and a REST/WebSocket API | Must |
| INT-2 | Cursor-on-Target export so ATAK/WinTAK shows vehicles and tasks | Should |
| INT-3 | MAVLink adapter with one PX4 or ArduPilot simulator (SITL) vehicle in the demo fleet | Should |
| INT-4 | MQTT telemetry bus and a ROS 2 bridge stub | Could |

## Real-vehicle integration

SHEPHERD talks to every vehicle through one adapter interface, and the simulator is just one adapter. Moving to real vehicles means adding an adapter, not changing SHEPHERD.

**Demo proof:** one vehicle in the live fleet runs real autopilot firmware (PX4 or ArduPilot in software-in-the-loop simulation) over MAVLink. SHEPHERD tasks it exactly like the simulated vehicles. Pitch line: *"That drone isn't ours. It runs the same autopilot software as thousands of real drones, and SHEPHERD just took control of it through a standard protocol."*

**The adapter contract** (one TypeScript interface, documented in the API):

- **Capability manifest:** vehicle type, task types it can do, payload limits, speed and endurance, sensors, autonomy features (for example, its own lost-link behaviour).
- **Telemetry stream (normalized):** WGS84 position and accuracy, altitude, heading, speed, energy percentage and estimated range, subsystem health flags, link quality, payload state, timestamp.
- **Command set (small and bounded):** follow route, go to point, hold, return to base, orbit at point (relay), start or stop task. Every command is checked against geofences and speed limits before it is sent.
- **Heartbeat and acknowledgement:** a command counts as done only when the vehicle acknowledges it; missing heartbeats raise a comms alert.

| Adapter | Protocol | Covers | Hackathon scope |
| --- | --- | --- | --- |
| Simulator | Internal | All vehicle types in the scenario | Built |
| MAVLink | MAVLink 2 | PX4 and ArduPilot vehicles: multirotors, VTOL, fixed-wing, and ArduPilot Rover UGVs; many commercial platforms | Built, with one SITL vehicle live in the demo |
| TAK | Cursor-on-Target XML over UDP | ATAK and WinTAK users in the field | Built: tracks and tasks appear on an ATAK phone in the demo |
| MQTT | MQTT 5, JSON payloads | Edge gateways and telemetry buses; topics such as `fleet/{id}/telemetry` | Built as the internal telemetry bus |
| ROS 2 | rosbridge WebSocket, Nav2 goals | ROS 2-based UGVs and research platforms | Stub plus message mapping |
| STANAG 4586 | NATO UAS interoperability (vehicle-specific module and control station) | Military UAS ground control stations | Architecture slide and message mapping: SHEPHERD acts at the tasking level; each platform's vendor module translates |

**Path to a real deployment** (pitch, not built): NATO C2SIM and NATO Vector Graphics (NVG) exchange with brigade command systems; an air-gapped server at the forward support point; mutual TLS between adapters and signed commands.

**Claude inside SHEPHERD:** the Claude Agent SDK writes proposal summaries and turns typed orders into constraints. It gets no built-in tools (no shell, no file access), only SHEPHERD's own read-only tools (read situation, read plan, propose constraint). So it never pauses for permission and cannot touch the running system. It authenticates with an API key rather than a personal subscription, which is what Anthropic's terms for the SDK expect. Every constraint it proposes still goes to the operator.

## UI/UX and visual design

The look is a dark tactical console in the EDTH colours: near-black surfaces, the event's yellow for anything that needs the operator, and status colours used only for meaning.

**Views**

1. **Operator console** (laptop): fleet list grouped by task on the left, the map in the centre, the approval queue and proposal cards on the right, and the task timeline along the bottom.
2. **Situation wall** (big screen): full-screen map, large KPIs, a banner for the current event, and a picture-in-picture 3D twin of the vehicle in focus. It has no controls, and the camera flies to each new event on its own.
3. **Instructor panel** (phone or tablet, joined by QR code): trigger story beats, inject faults, switch fleet size.
4. **Vehicle detail:** the 3D twin with a realistic ↔ X-ray hologram toggle, telemetry gauges and sparklines, a subsystem tree, and the vehicle's event log. In X-ray mode the failing part glows: battery cells in red, a dead radio flashing. We build the models ourselves as low-poly meshes with named parts (battery, radio, motors, tracks, rotors). Downloaded models are single meshes with no internal parts to highlight, and their licences vary.

**Map**

- MapLibre with a dark vector basemap from OpenStreetMap, served from local files (PMTiles) so it works offline.
- NATO APP-6 symbols for vehicles and sites (milsymbol), with standard affiliation colours.
- Layers: routes, proposed ghost routes, animated comms links that thin and break as signal drops, pulsing jamming domes, GNSS uncertainty ellipses, reconnaissance coverage (fresh to stale), operator constraint areas, MGRS grid.
- One key toggles 2D ↔ 3D: the map tilts onto real terrain elevation, and jamming zones become domes.
- Coordinates in MGRS; times as local, Zulu and DTG (for example 240110ZNOV26).

**Palette** (taken from the events.eurodefense.tech dark theme):

| Token | Hex | Use |
| --- | --- | --- |
| Background | `#0D1215` | App background, map surround |
| Surface | `#181E21` | Panels, cards |
| Surface raised | `#242A2D` | Hover, selected rows, inputs |
| Line | `#50565A` | Borders, dividers |
| Text | `#EBF3F7` | Primary text |
| Text muted | `#929A9D` | Labels, secondary values |
| Accent | `#DFB844` | Proposals, selection, "needs you", brand |
| Accent hover | `#F3CC5A` | Hover and focus on accent elements |
| Warning | `#F09D24` | Degraded: low energy, weak link |
| Critical | `#C12D30` | Failure, lost vehicle, P1 task |
| OK | `#50D477` | Healthy, task complete |
| Info | `#3284D0` | Neutral information, relay links |

The site's own warning tone (`#BC8A26`) is too close to the yellow accent, so warnings use its orange (`#F09D24`) instead. Status never relies on colour alone: every state also has an icon or shape, so it stays readable for colour-blind viewers.

**Typography:** Jockey One (the eurodefense.tech headline face) for the logo and big wall numbers; IBM Plex Sans for the UI; IBM Plex Mono for telemetry, MGRS and DTG.

**Audio:** a distinct tone per severity, and a synthetic radio voice for key events ("ROVER-3, battery critical, eighteen percent"). Scripted beats use pre-recorded clips so they sound the same every run.

## Architecture and tech stack

One TypeScript monorepo: a Node server runs the simulation, the planner and the adapters, and browsers connect over WebSocket. Every event, proposal and decision is appended to one event log, so the after-action replay comes almost for free.

```mermaid
flowchart TB
    subgraph Clients
        OC[Operator console]
        SW[Situation wall]
        IP[Instructor panel]
        AT[ATAK phone]
    end
    subgraph Server["SHEPHERD server (Node, runs on one laptop)"]
        direction LR
        TB[Telemetry bus] --> WS[World state] --> ED[Event detector] --> PL[Planner] --> DI[Dispatcher]
        LOG[(Event log: every event, proposal and decision)]
    end
    subgraph Adapters
        AS[Simulator]
        AM[MAVLink]
        AR["ROS 2 (stub)"]
        AN["STANAG 4586 (map)"]
    end
    subgraph Vehicles
        VS[Simulated fleet]
        VP[PX4/ArduPilot SITL]
        VR[ROS 2 UGVs]
        VU[Military UAS]
    end
    OC & SW & IP <-- WebSocket --> Server
    AT <-- CoT --> Server
    Server <-- "telemetry up, commands down" --> AS & AM & AR & AN
    AS <--> VS
    AM <--> VP
    AR -.-> VR
    AN -.-> VU
```

Proposals travel up to the operator's screens; only approved decisions reach the dispatcher and go down through the adapters. Dotted links are real vehicles later, through the same adapters, with no change to SHEPHERD.

| Layer | Choice | Why |
| --- | --- | --- |
| Repo | npm workspaces; shared schema package (zod) used by server and client | One set of types front to back; the JSON scenario is validated by the same schema |
| Frontend | React + Vite, Zustand, Tailwind with the palette as tokens | Fast to build, fast hot reload |
| Map | MapLibre GL + deck.gl, terrain from an elevation tile set, milsymbol for APP-6 | GPU rendering that handles thousands of objects; real 2D ↔ 3D toggle |
| 3D twin | react-three-fiber + drei, glTF models, custom hologram and X-ray shader | Realistic and hologram modes from the same model |
| Telemetry charts | uPlot | Handles 10 Hz streams without lag |
| Server | Node 22, Fastify, WebSocket; simulation loop at 10 Hz | Simple, and the same language as the client |
| Planner | Greedy insertion with regret ranking, then local search; reasons recorded at every step | Fast at 200 vehicles and naturally explainable; returns a valid plan within a time budget |
| Routing | Road graph from an OpenStreetMap extract of Lithuania, A* with risk-weighted edges | Real roads; risk is part of the route cost |
| LLM (optional) | Claude Agent SDK (API key) for proposal summaries and for parsing typed orders; only SHEPHERD's read-only tools | Advisory only: it never makes a decision; templated fallback; cached for the scripted beats |
| Integration | MAVLink (node-mavlink), embedded MQTT broker (Aedes), CoT over UDP, rosbridge client | Standard protocols the jury recognizes |
| Run | `npm run dev` starts everything on one laptop; local Wi-Fi hotspot for the instructor phone and the ATAK phone | No internet needed |

**Data flow:** adapters → telemetry bus → world state → event detector → planner → proposal → operator → decision → command dispatcher → adapters. Each arrow writes to the event log.

## Data model and JSON scenario

A scenario is one JSON file: the area, sites, vehicles, tasks, threat zones, and a timed script of events. If the organisers publish a common scenario format, we write an importer for it rather than changing our model.

```json
{
  "schema": "shepherd.scenario/v1",
  "id": "lt-brigade45-0310",
  "name": "Night resupply, 03:10 crisis",
  "start": "2026-11-24T02:50:00+02:00",
  "seed": 45,
  "area": { "bbox": [24.90, 54.10, 25.60, 54.45], "roads": "osm/lt-rudninkai-eisiskes.pmtiles" },
  "sites": [
    { "id": "FSP", "kind": "forward_support_point", "pos": [25.13, 54.38] },
    { "id": "COY2", "kind": "company_position", "pos": [25.38, 54.30] }
  ],
  "vehicles": [
    { "id": "ROVER-3", "type": "ugv.tracked", "capabilities": ["cargo"],
      "payload": { "kind": "ammo", "kg": 600 }, "pos": [25.26, 54.34],
      "energy": { "pct": 0.41, "capacity_kwh": 20 }, "comms": { "via": "RELAY-2" } },
    { "id": "HAWK-2", "type": "uav.vtol", "capabilities": ["recon.eo_ir", "relay"],
      "energy": { "pct": 0.77, "endurance_min": 90 } }
  ],
  "tasks": [
    { "id": "T-14", "type": "deliver", "cargo": "ammo", "from": "FSP", "to": "COY2",
      "priority": 3, "due": "03:40", "done_when": { "arrived": true, "unload_s": 120 } }
  ],
  "zones": [
    { "id": "EW-1", "kind": "jamming", "effects": ["gnss", "radio"], "polygon": [[25.42, 54.22], [25.55, 54.22], [25.55, 54.33], [25.42, 54.33]], "active": false }
  ],
  "script": [
    { "t": "03:10", "event": "energy_anomaly", "vehicle": "ROVER-3", "set": { "energy.pct": 0.18 } },
    { "t": "03:13", "event": "zone_activate", "zone": "EW-1" },
    { "t": "03:17", "event": "new_task", "task": { "id": "T-21", "type": "deliver", "cargo": "medical", "priority": 1, "to": "PLT3-2" } }
  ]
}
```

**Runtime messages** (WebSocket and REST, defined in the shared schema):

- **Telemetry:** vehicle id, time, position and accuracy, altitude, heading, speed, energy, link quality, health flags.
- **Proposal:** id, trigger event, solve time in ms, and a list of changes. Each change has a kind (reassign, reroute, return, retask), vehicle, task, before and after, reasons (factor, value, weight) and the alternatives considered.
- **Decision:** proposal and change id, verdict (approve, modify or reject), an optional constraint, the operator, and a timestamp.
- **Command:** vehicle id, command, parameters, the decision it came from, acknowledgement state.

### Vehicle planning profile

Every number the simulation and the planner use about a vehicle comes from its **planning profile**
(`packages/shared/src/profile.ts`). Each field has a per-type default; any vehicle can override any field directly on
its entry in the scenario JSON (see `data/scenarios/lt-brigade45-0310.json`).

**Fixed per vehicle (scenario):**

| Field | Unit | Meaning | Defaults (UGV · VTOL UAV · multirotor · USV) |
|---|---|---|---|
| `type` | | ugv.tracked, uav.vtol, uav.multirotor, usv.surface | |
| `capabilities` | | cargo, recon.eo_ir, recon.radar, relay, search | |
| `capacityKg` | kg | maximum payload (0 = carries nothing) | 800 · 0 · 0 · 0 |
| `cargoKinds` | | cargo it may carry (e.g. only some UGVs carry medical or fuel) | all · none · none · none |
| `cruiseKmh` | km/h | speed on the best surface; UGVs scale the road-class speeds by `cruiseKmh / 20` | 20 · 60 · 40 · 18 |
| `energyPerKm` | battery fraction per km | ground travel cost | 0.01 · 0 · 0 · 0 |
| `energyPerMin` | battery fraction per minute | flight / sailing cost | 0 · 1/90 · 1/90 · 1/240 |
| `radioRangeM` | m | range to the FSP radio | 12 000 · 30 000 · 30 000 · 12 000 |
| `relayRangeM` | m | relay aircraft: reach to the ground units it relays for (×0.22 inside jamming) | 0 · 18 000 · 18 000 · 18 000 |
| `homeBase` | site id | where it returns, reloads and recharges | FSP |
| `sensorSwathM` | m | sensor footprint width for recon and search | 0 · 1 500 · 800 · 3 000 |
| `loadSpeedPenalty` | fraction | speed lost at full load, linear in between | 0.15 · 0 · 0 · 0 |
| `loadEnergyPenalty` | fraction | extra energy at full load, linear in between | 0.20 · 0 · 0 · 0 |

**Live, observed** (from the last report that reached the FSP, never ground truth): position, `energy` (0–1),
`contact` and data age (now − `lastContact`), `status`, `faults` (health), `taskId`, `availableAt` (sim time the vehicle
is free of its current one-off job: now if idle, after delivery + unload, after the drive home, after a recovery crew
or pack swap; undefined while on a continuous job such as a patrol or relay orbit), `payload` kind **and kg**.

**Derived by the planner:** range left with reserve, can-get-home (energy to the home base with a margin), time on
station (aircraft: energy minus transit and bingo fuel), availability, and (planned) an uncertainty margin that grows
with data age.

**Load effect (UGVs):** speed × (1 − `loadSpeedPenalty` × load/capacity); energy per km × (1 + `loadEnergyPenalty` ×
load/capacity). A full rover is 15 % slower and uses 20 % more battery per km; it drives back empty after unloading.

### Environment: roads, weather, river

`packages/shared/src/environment.ts`. The simulation holds the truth (`Simulation.environment`); the operator and the
planner only know **forecasts** (refreshed every 10 min) and **reports** from vehicles in contact
(`Simulation.known`), so a sudden storm or a cratered road is a real surprise.

| Condition | Source | Effect |
|---|---|---|
| Road roughness 0–3 | OpenStreetMap `surface`, `tracktype`, `smoothness` per road segment (`data/roads.json`, 5th edge field) | UGV speed × 1 / 0.9 / 0.75 / 0.55, energy × 1 / 1.08 / 1.2 / 1.4 |
| Rain (0 none, 1 light, 2 heavy) | weather cell | heavy rain: unpaved roads +1 roughness (mud); light rain: rough roads +1 (slippery) |
| Wind (km/h, from °) | weather cell | aircraft ground speed ± wind, energy × (1 + 0.5 · wind / cruise); above the profile's `maxWindKmh` the aircraft returns to base and the planner won't use it |
| Fog | weather cell | recon footprint narrows (fewer roads count as scouted) |
| Temperature (°C) | weather cell | below 0 °C each degree costs ~1.2 % more energy |
| River current (km/h) | per waterway | boat speed over ground = cruise ± current (downstream / upstream) |
| Road damaged / blocked | road condition (circle) | damaged = very rough; blocked = impassable: a UGV reaching it stops with its cargo, reports it, and its task is re-planned around it |

The operator learns of road damage when a vehicle in contact gets within 400 m of it or a recon drone flies over it
after it appeared. Plan cards name the conditions that slow a route ("slower: mud after heavy rain").

**Injects** (Injector Engine, `{ type: "inject", injection }`):
`{ kind: "weather", name?, center?, radiusM?, windKmh?, windFromDeg?, rain?, fog?, temperatureC? }` (no center = whole map;
omitted fields keep their value) · `{ kind: "clear-weather", id }` · `{ kind: "river-current", waterway, currentKmh }` ·
`{ kind: "road-condition", center, radiusM, condition: "rough" | "blocked", name? }` · `{ kind: "clear-road-condition", id }`.
The Injector Engine receives the true environment in its `truth` message (`environment`); operator clients get the known one in `plan.environment`.

## Scalability: 12 to 200 vehicles

As the fleet grows, the operator stops managing vehicles and starts managing exceptions. The demo proves this by switching sizes live while the decision rate stays on screen.

| Fleet | Echelon | What the operator sees | What the operator does |
| --- | --- | --- | --- |
| 12 | Challenge scenario | Every vehicle and every change | Approves each change |
| 50 | Battalion | Vehicles grouped by task force and area; only groups with problems expand | Approves per group; routine changes (for example, return under 15% battery) run under pre-authorized rules |
| 200 | Brigade | Clustered symbols and density layers; an attention queue ranked by mission impact | Sets policy, reviews only the highest-impact changes, can delegate areas to a second operator |

**How it scales technically**

- **Planner:** tasks are clustered by area, each cluster is solved in parallel, then results are stitched. On each event only the affected part is repaired, not the whole plan.
- **Rendering:** WebGL instanced layers in deck.gl, symbol clustering when zoomed out, and less detail for vehicles off screen.
- **Telemetry:** 10 Hz for the vehicle in focus, 1 Hz for the rest; the server combines updates into batches before sending.
- **Measured live:** replan time and decisions per minute at each size. The claim to prove: fleet size grows 16× while operator decisions per minute stay roughly flat.

## Non-functional requirements

The demo must never depend on the venue: it runs on one laptop with no internet, and every scripted beat behaves the same on every run.

| Area | Requirement |
| --- | --- |
| Performance | Map at 60 fps with 200 vehicles on the demo laptop; replan under 500 ms at 12 vehicles and under 2 s at 200; telemetry to screen under 200 ms |
| Reliability | Fully local: map tiles, terrain, models, fonts and audio bundled. The LLM is optional, with templated fallback and cached text for scripted beats. Hotkeys reset to any story beat. A recorded backup video is ready |
| Determinism | Seeded simulation; the scripted storyline is identical every run, even with live injection afterwards |
| Planner robustness | Always returns a valid plan within its time budget (greedy result first, improved if time allows); tested against 1,000 random fault combinations before the demo |
| Security (designed, not built) | Mutual TLS between server and adapters, signed and logged commands, roles (operator, supervisor, observer), append-only audit log, air-gapped deployment |
| Ergonomics | Night-ops dark theme with no pure white; text readable from 3 m on the wall display; status shown by shape as well as colour; full keyboard control |
| Responsible AI (pitch) | Meaningful human control by design; maps to NATO's principles of responsible use of AI: lawfulness, accountability, explainability and traceability, reliability, governability, bias mitigation |

## Live demo plan

A five-minute run-of-show: the scripted crisis first, then the jury breaks things live, then scale and integration. The slot length is unknown and there may be Q&A, so there are two cuts: 5 minutes as below, and 3 minutes that skips the scale and integration beats and keeps them ready as live answers in Q&A.

| Time | Beat | Wall screen | Who acts |
| --- | --- | --- | --- |
| 0:00 | Hook: a quiet night, 12 vehicles on real terrain, 3D fly-in | 3D map, KPIs all green | Presenter |
| 0:30 | 03:10–03:17: three crises in ten minutes, radio voice for each | Alerts, link breaking, jamming dome | Script |
| 1:30 | Plan B in under a second, with reasons; operator approves two changes and overrides one by typing "ALPHA north under observation"; SHEPHERD re-plans | Ghost routes, proposal cards, solve time | Operator |
| 2:30 | Time compressed 30×: link restored, medical delivery arrives, plan A vs plan B KPIs | KPI panel | Script |
| 3:00 | Live injection: a judge scans a QR code and kills a vehicle or jams an area; SHEPHERD reacts on the spot | X-ray twin of the failed vehicle | Judge |
| 3:45 | Scale: 12 → 50 → 200, same workflow, decisions per minute on screen | Clustered map, attention queue | Operator |
| 4:15 | Integration: the PX4 vehicle takes a task; the ATAK phone under the document camera shows the fleet; API on one slide | Map plus phone | Presenter |
| 4:45 | After-action replay: scrub back to 03:17 and show every decision and why; close | Timeline scrubber | Presenter |

**Setup:** operator laptop on HDMI to the wall screen (second browser window in wall mode); instructor phone and ATAK phone on the laptop's Wi-Fi hotspot.

**Fallbacks:** hotkeys to jump to any beat; a recorded video of the full run; injection limited to tested fault types; the LLM stays on (venue internet is confirmed) but switches to templated text automatically if a reply takes longer than 3 s.

## 48-hour build plan

The ugly end-to-end storyline must work by Saturday midday; after that every hour goes to features in priority order, and Sunday afternoon is only rehearsal.

| Phase | When | Work | Gate at the end |
| --- | --- | --- | --- |
| Skeleton | Fri evening, 0–6 h | Monorepo, schema, corridor map, vehicles on roads | Gate 1: moving on real roads |
| Core loop | Sat morning, 6–18 h | Planner, events, proposals, approve and override | **Gate 2: storyline end to end** |
| Wow factor | Sat, 18–30 h | 3D twin, faults, explanations, wall and instructor views | Gate 3: feature freeze |
| Scale, integrate | Sun, 30–40 h | 50 and 200 vehicles, MAVLink, CoT, replay, audio | Gate 4: SITL in, or cut |
| Rehearse | Sun, 40–48 h | 3 full run-throughs, backup video, fixes only | Demo |

Gate 2 is the one that matters: once the ugly storyline runs end to end, everything after it only adds polish to a demo that already works.

**Roles** (2–3 developers):

| Role | Owns |
| --- | --- |
| Engine | Simulator, energy and comms models, planner, explanations, adapters (MAVLink, CoT, MQTT) |
| Glass | Map, 2D/3D, APP-6 symbols, 3D twin, console and wall views, timeline |
| Show (third person, or split between the two) | Scenario data and OSM extract, audio and radio voice, instructor panel, after-action review, pitch, slides, rehearsals |

**Cut order** if time runs short (first cut first): ROS 2 stub → typed and spoken orders → alternative plans → GNSS ellipses and line-of-sight → timeline view → MAVLink SITL vehicle. The 19 Must requirements are never cut.

## Risks, decisions and open questions

The biggest risk is scope: this spec is deliberately ambitious, so the gates and the cut order decide what ships.

| Risk | Mitigation |
| --- | --- |
| Too much for 48 hours | Must/Should/Could split, hard gates, feature freeze Saturday night |
| Venue network fails | Everything local; LLM optional; hotspot for phones |
| 3D terrain is slow on the demo laptop | Level of detail, 3D toggle off by default on the wall, test on the real laptop Friday |
| Live injection hits a planner edge case | Time-boxed greedy fallback always returns a plan; 1,000 random fault runs before the demo; injection menu limited to tested faults |
| PX4/ArduPilot SITL setup eats hours | Docker image prepared Friday; cut if not working by Sunday 10:00 |
| Real location seen as sensitive | Public OSM only, fictional positions; ask the organisers |
| Realistic 3D models unavailable or badly licensed | Build low-poly models ourselves with named parts; hologram mode alone is the minimum |

**Decisions so far**

| Question | Decision |
| --- | --- |
| Name | SHEPHERD |
| Corridor | Rūdninkai → Šalčininkai → Eišiškės along the Belarus border; public OpenStreetMap data, fictional positions |
| Hardware | None; the MAVLink SITL vehicle is the integration proof |
| Internet | Available; Claude via the Agent SDK is on during the demo, with automatic fallback |
| Operator on stage | Francesco |
| 3D models | Built by the team: low-poly with named subsystem parts |

**Still open**

- [ ] Pitch slot length and whether there is Q&A (prepare both cuts and backup answers)
- [ ] Do the organisers provide a common JSON scenario? Ask on day one
- [ ] Are the organisers comfortable with a real border location?
