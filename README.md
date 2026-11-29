<p align="center">
  <img src="docs/assets/banner.png" alt="SHEPHERD by the AeroCyber Defense Team: one operator, a whole fleet, human in the loop" width="100%">
</p>

<p align="center">
  <b>Supervised Human-Enabled Planning for Heterogeneous Expeditionary Robotic Deployments</b><br>
  Decision support that lets <b>one operator</b> run a mixed fleet of drones, ground robots and boats,<br>
  replanning in milliseconds when things go wrong, and never acting without human approval.
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=giSSJndOqnc"><img alt="Watch the demo on YouTube" src="https://img.shields.io/badge/Demo-YouTube-ff0000?style=flat-square&logo=youtube&logoColor=white&labelColor=0d1215"></a>
  <img alt="EDTH Hackathon Berlin 2026" src="https://img.shields.io/badge/EDTH-Hackathon%20Berlin%202026-dfb844?style=flat-square&labelColor=0d1215">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white&labelColor=0d1215">
  <img alt="React" src="https://img.shields.io/badge/React-18-61dafb?style=flat-square&logo=react&logoColor=white&labelColor=0d1215">
  <img alt="MapLibre and deck.gl" src="https://img.shields.io/badge/MapLibre%20%2B%20deck.gl-map%20%26%203D-80d4f5?style=flat-square&labelColor=0d1215">
  <img alt="Node 22" src="https://img.shields.io/badge/Node-22%2B-5fa04e?style=flat-square&logo=nodedotjs&logoColor=white&labelColor=0d1215">
  <img alt="Tests" src="https://img.shields.io/badge/tests-139%20passing-4ade80?style=flat-square&labelColor=0d1215">
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=giSSJndOqnc"><b>Video demo</b></a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-the-0310-crisis">Scenario</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-status-and-roadmap">Roadmap</a> ·
  <a href="#-team">Team</a>
</p>

---

<p align="center">
  <a href="https://www.youtube.com/watch?v=giSSJndOqnc">
    <img src="docs/assets/demo-video.jpg" alt="Watch the SHEPHERD demo on YouTube: the 03:10 crisis" width="100%">
  </a>
  <br><sub><a href="https://www.youtube.com/watch?v=giSSJndOqnc">▶ Watch the demo on YouTube</a></sub>
</p>

## 🎯 The problem

A unit near the Lithuanian border is waiting for urgent blood products. The rover carrying them has a failing battery, and jamming has just cut a radio relay. The only person who can re-task the fleet is **one operator, already tracking dozens of unmanned vehicles** across land, air and water.

Today that coordination happens by hand: radios, separate screens and mental arithmetic over every battery, route, threat and priority. It doesn't scale, and under stress it breaks.

## 🛰️ What SHEPHERD does

- **Keeps one live picture** of the fleet: positions, energy, radio links, faults, tasks, roads and weather, on a tactical map with NATO APP-6 symbols.
- **Spots problems before they bite**, such as a rover that can't finish its delivery and still get home, or vehicles that went silent inside a jamming zone.
- **Proposes the best plan, not just a good one.** Every job is weighed against every vehicle together, and the planner returns the proven-optimal assignment under its cost model in milliseconds.
- **Explains every change** in plain language: the problem, why this plan, what it costs, and a *decide-by* time.
- **Keeps the human in charge.** Approve, reject or constrain any plan in one click. SHEPHERD replans around the operator's judgment, for example *"avoid that road, it's under observation"*.
- **Plans only from what the operator can see.** A vehicle out of contact is planned from its last known position, never from hidden ground truth.

## 🎬 The 03:10 crisis

The demo scenario is a night resupply along a 40 km corridor behind the NATO forward line in Lithuania. One operator runs 14 vehicles: resupply rovers, scout drones, radio relays and river boats. Then, within ten minutes, three things go wrong.

| ⚡ 03:10 · Battery failure | 📡 03:13 · Border jamming |
|:--|:--|
| ![ROVER-3 battery failure and recovery plan](docs/assets/console-decision.jpg) | ![Jamming zone and the relay proposal](docs/assets/console-jamming.jpg) |
| ROVER-3 drops to 18 %. SHEPHERD sends it home before it strands and gives its 600 kg of ammo to a spare rover. | GNSS and radio jamming cut off two rovers. SHEPHERD proposes pulling scout drone HAWK-2 off patrol to relay their radio link. |

At **03:17** a life-critical medical request arrives. SHEPHERD assigns the fastest route, and the operator overrides it ("that road is under observation"). SHEPHERD replans around her decision in milliseconds. See it all in the [video demo](https://www.youtube.com/watch?v=giSSJndOqnc); the full run-of-show is in [docs/DEMO.md](docs/DEMO.md).

### Why not just "most urgent job first"?

<p align="center">
  <img src="docs/assets/greedy-vs-shepherd.jpg" alt="Greedy dispatch delivers 2 of 4 requests; SHEPHERD's joint assignment delivers 4 of 4" width="100%">
</p>

Greedy dispatch takes the most urgent job, then grabs the best free rover for it, and strands two requests. SHEPHERD weighs every job against every vehicle **together** and delivers all four. Both panels are real planner output on the real road network.

### More views

| Live sensor feed | 3D terrain |
|:--|:--|
| ![Simulated EO/IR camera feed from a drone](docs/assets/console-camera.jpg) | ![3D terrain view with the relay proposal](docs/assets/console-3d.jpg) |
| A simulated EO / IR / night-vision camera rides with the selected vehicle over real imagery. | Terrain and a tilted camera in one click, with proposed routes drawn in place. |

| Injector Engine (exercise control) |
|:--|
| ![Injector Engine showing ground truth, scripted injects and the operator's reactions](docs/assets/injector.jpg) |
| A second screen for exercise control. It sees ground truth, owns the clock, and fires scripted or live faults, jamming, weather and new task requests while watching how the operator reacts. |

## 🧠 How it works

```mermaid
flowchart LR
    subgraph Field["Simulated field"]
        SIM["Vehicles, roads, weather<br/>(ground truth)"]
    end
    subgraph Server["SHEPHERD server"]
        OBS["Operator's picture<br/>(last reported state)"]
        MON["Independent monitor<br/>detects problems"]
        PLAN["Planning worker<br/>A* routes + optimal assignment"]
        CMD["Commands and receipts"]
    end
    OP(["Operator<br/>console :5173"])
    INJ(["Exercise control<br/>Injector :5174"])

    SIM -- telemetry over radio links --> OBS
    OBS --> MON --> PLAN
    PLAN -- "proposal + reasons" --> OP
    OP -- "approve / reject / constrain" --> CMD
    CMD -- orders --> SIM
    INJ -- "faults, jamming, requests" --> SIM
```

1. **Detect.** An independent monitor checks energy, comms, task deadlines and blocked roads against the operator's picture.
2. **Generate options.** A\* over an 8,396-junction OpenStreetMap road graph prices each vehicle–job option in time, energy and risk, including weather, surface roughness and roads the operator wants to avoid.
3. **Optimise.** Branch and bound finds the exact best assignment, ranked deadlines first, then task value, then time and energy. When the search grows too large, the Hungarian algorithm takes over with the same exact optimum.
4. **Explain and ask.** The plan arrives as a short decision card. Nothing moves without approval, unless the operator explicitly delegates routine actions.

Details and references are in [docs/ALGORITHMS.md](docs/ALGORITHMS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## 🚀 Quick start

Requires **Node 22+**.

```bash
npm install
npm run dev
```

| URL | What |
|:--|:--|
| http://localhost:5173 | **SHEPHERD**, the operator console (main screen) |
| http://localhost:5174 | **Injector Engine**, exercise control (second screen) |
| `:8787` | Server: simulation, monitor, planning worker, WebSocket `/ws` |

Press **⏭** in the top bar to jump to the next scripted event, then approve or override the plan in the **PLAN** tab.

> **Online or offline maps.** By default the app is fully offline, with a bundled map of the mission corridor. For the worldwide basemap, 3D terrain and satellite imagery in the camera feed, create `apps/web/.env.local` with `VITE_ONLINE_IMAGERY=true` and restart.

<details>
<summary><b>Tests, evaluation and other scripts</b></summary>

```bash
npm test               # server: planner, monitor, commands, scale and fuzz tests
npm run test:web       # frontend state, freshness and selection
npm run typecheck      # all packages
npm run evaluate       # reproducible strategy comparison (priority-rule vs greedy vs optimal)
npm run build:scale    # generate large-fleet scenarios
```

Results and method are in [docs/EVALUATION.md](docs/EVALUATION.md).
</details>

## 🗂️ Repository

```
apps/
  server/      Fastify + WebSocket server: simulation, monitor, planner worker, CoT exporter
  web/         React operator console and Injector Engine (MapLibre, deck.gl, three.js)
packages/
  shared/      Shared types and zod protocol schemas
data/          Scenarios, OpenStreetMap roads, waterways, elevation
docs/          Architecture, algorithms, demo script, evaluation, integration, Q&A
brand-kit/     Logo, fonts, pitch slides and visuals
scripts/       Road, map, terrain and evaluation tooling
```

## 🧭 Status and roadmap

Built in one weekend at the EDTH Hackathon Berlin 2026.

| ✅ Working today | 🔜 Next |
|:--|:--|
| Simulated mixed fleet: rovers, drones, relays, boats | **Integration with real hardware**: MAVLink, ROS 2, SAPIENT |
| Faults, jamming, weather and new tasks, scripted or injected live | **In-field testing** with a real unit |
| Optimal, explained replanning with one-click approval and override | **Multi-operator support** |
| Tested with fleets of up to 200 vehicles under jamming | Planning sequences of tasks over a time horizon |
| Read-only Cursor-on-Target (CoT) export with loopback tests | Verifying rendering in ATAK / WinTAK |

What's proven and what isn't is spelled out in [docs/ALGORITHMS.md](docs/ALGORITHMS.md) and [docs/INTEGRATION.md](docs/INTEGRATION.md). Vehicle adapters are target architecture, not shipped interfaces.

## 👥 Team

**AeroCyber Defense Team**

| | |
|:--|:--|
| **Cemre Dekeli** | Electronics engineer |
| **Vincenzo Junior Di Rosa** | Aerospace engineer |
| **Francesco Balassone** | Cybersecurity & AI engineer |

## 📚 Documentation

[Challenge brief](docs/CHALLENGE.md) · [Spec](SPEC.md) · [Architecture](docs/ARCHITECTURE.md) · [Algorithms](docs/ALGORITHMS.md) · [Demo script](docs/DEMO.md) · [Operator guide](docs/OPERATOR_GUIDE.md) · [Scenario builder](docs/SCENARIO_BUILDER.md) · [Integration](docs/INTEGRATION.md) · [Evaluation](docs/EVALUATION.md) · [Jury Q&A](docs/QA.md)

## 🙏 Acknowledgements

Built at the European Defense Tech Hub (EDTH) hackathon in Berlin.
Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL) · basemap © [CARTO](https://carto.com) · imagery © Esri, Maxar, Earthstar Geographics · terrain: Mapzen / AWS Terrain Tiles · military symbols by [milsymbol](https://github.com/spatialillusions/milsymbol).

<p align="center"><sub>One operator. A whole fleet. Human in the loop.</sub></p>
