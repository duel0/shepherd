# How SHEPHERD decides: algorithms and references

SHEPHERD turns a changing situation into a plan in four steps. Each step uses a well-established
algorithm; this document explains what each one does, why we chose it, and where it lives in the code.

```
 situation ──► 1. detect problems ──► 2. options + cost ──► 3. optimal plan ──► 4. explain ──► operator
 (reports,     (energy, comms, tasks,   (A* routes, profiles,  (branch & bound;    (problem/why/solution,
  forecasts)    search, blocked roads)   weather, ranked cost)  Hungarian at scale)  what-if, decide-by)
```

All planning uses the **operator's picture**: the last telemetry each vehicle sent, plus weather and road
conditions as forecast or reported. It never uses ground truth, so a vehicle out of contact is planned from its
last known position and a cratered road nobody has seen yet is a real surprise.

> **What is proven, and what isn't (iteration 1).** For each decision SHEPHERD finds the **exact optimum
> assignment** ("who does what now") among the options it generates, ranked by the scenario's objective
> (deadlines first, then task value, then time and energy). That is a proof about *this decision under this
> model*, not about the whole mission: options are built one step ahead (a vehicle does its next job, plus at most
> one queued job after its current delivery), and the cost model is our design, validated on test scenarios, not
> on real operations. **Iteration 2** (roadmap) plans sequences of tasks over a time horizon (§3d).

---

## 1. Shortest paths on the road network: A\*

**What.** A\* finds the least-cost path in a graph by expanding nodes in order of
`g(n) + h(n)`: the cost so far plus an estimate of the cost to the goal. If the estimate never
over-estimates the true cost (it is *admissible*), the first path that reaches the goal is optimal.

**In SHEPHERD.**
- Graph: 8,396 junctions and 10,256 road segments (≈ 4,000 km) built from OpenStreetMap.
- Edge cost = travel time = length ÷ speed. The speed is the road class limit on a good surface (20 km/h on main
  roads, 16 km/h on tracks, reference vehicle) × the segment's **surface roughness** from OpenStreetMap
  (`surface`, `tracktype`, `smoothness`: smooth × 1, fair × 0.9, rough × 0.75, very rough × 0.55). In the
  corridor: 595 km smooth, 437 fair, 2,130 rough, 869 very rough. The result is multiplied by an **edge factor**:
  - known weather and damage: heavy rain turns unpaved roads to mud (one grade rougher), a known crater or
    "bridge out" makes the edge impassable (factor ∞);
  - × 25 on roads the operator flagged as "prefer to avoid", ∞ on roads the operator forbade;
  - × 1.6 on roads not scouted in the last 30 minutes, for urgent (P1/P2) deliveries.
- Each vehicle's time and energy along the route then use its **planning profile** (cruise speed, energy per km,
  load: a full rover is 15 % slower and uses 20 % more energy per km) and the roughness energy factor (up to × 1.4).
- Heuristic: straight-line distance ÷ the fastest possible speed. It never over-estimates (all factors ≥ 1), so
  the route is optimal for the cost.
- Typical query: about 1 ms; nearest-road lookups use a grid index (~0.001 ms).

**Code.** `apps/server/src/roads.ts` → `Roads.route()`; profiles in `packages/shared/src/profile.ts`; conditions
in `packages/shared/src/environment.ts`.

**References.**
- Hart, P. E., Nilsson, N. J., & Raphael, B. (1968). A formal basis for the heuristic determination of minimum cost paths. *IEEE Transactions on Systems Science and Cybernetics*, 4(2), 100–107.
- Dijkstra, E. W. (1959). A note on two problems in connexion with graphs. *Numerische Mathematik*, 1, 269–271. (A\* with h = 0.)

---

## 2. Options and the cost model

For every **need** (a delivery that needs a vehicle, or a group of units that needs a radio relay)
SHEPHERD lists every vehicle that could do it, with a feasibility check and a **cost** in
minute-equivalents.

**Feasibility** (an option is dropped if any fails):
- capability and equipment: cargo kind allowed for that vehicle, load within its **capacity**; "already
  carrying it" needs the same kind **and enough kg** on board; relay radio for relays; a camera for search;
- radio contact, not out of power, not waiting for a recovery crew, not excluded by the operator;
- energy: a UGV must drive to the task's **origin** (where the cargo is), to the destination, and **back to its home
  base along a real road route**, with a 3 % reserve; an aircraft must reach the point, stay (relay: 20 min;
  search: the whole sweep) and still have **bingo energy** (fly home + 5 % reserve);
- wind: an aircraft is grounded above its profile's wind limit (multirotor 40 km/h, VTOL 55 km/h);
- a vehicle busy with another task can only be taken if the new task is at least two priority levels more urgent
  (preemption); otherwise it may take the new task **right after** its current delivery (a one-slot queue,
  priced with the real waiting time).

**Large fleets.** Only the 12 nearest eligible vehicles per need are routed and costed in full; the others are
listed on the card as "+N more, farther away".

**Search options.** A camera drone flies a lawnmower pattern over the area, lines spaced by 80 % of its sensor
footprint (35 % in known fog, so fog means more passes); the task is done at 90 % of the area seen.

**Cost of a delivery option**

```
cost = w_time(p) · ETA[min] + w_late(p) · lateness[min] + dropped-task penalty + energy-risk penalty
```

| Priority | w_time | w_late | Cost if left unserved |
|---|---|---|---|
| P1 (life-saving) | 3 | 40 | 20,000 |
| P2 | 2 | 15 | 5,000 |
| P3 | 1 | 3 | 1,500 |
| P4 (routine) | 0.5 | 1 | 500 |

**Cost of a relay option** = 8 · transit[min] + 60 if it can stay < 40 min + what it gives up
(400 to leave another relay post, 40 to pause a recon task). Leaving units out of contact costs
3,000 per unit.

The weights encode doctrine: a P1 delivery that is 1 minute late costs as much as 13 minutes of
extra travel, and leaving a P1 casualty request unserved is worse than any feasible assignment.

**Ranked objective (configurable per scenario).** Plans are compared component by component, not as one weighted
sum:

1. **primary deadlines missed**: tasks with priority ≤ `primaryMaxPriority` (default P1) that are late or unserved;
2. **value lost**: value of tasks left unserved or dropped (default P1 100, P2 40, P3 10, P4 4; 30 per unit left
   out of radio contact);
3. **cost**: the weighted time, lateness and energy risk above.

So no amount of saved driving time can buy a missed casualty deadline. The order is set in the scenario's
`objective` (e.g. `["cost"]` for a game that only rewards speed).

**Code.** `apps/server/src/planner.ts` → `deliveryOptions()`, `relayOptions()`, `searchOptions()`, `afterCurrent()`;
objective schema in `packages/shared/src/types.ts` (`ObjectiveSchema`).

---

## 3. Choosing the plan: greedy baseline vs. branch and bound

The decision is an **assignment problem**: give each need at most one vehicle, use each vehicle at
most once, and minimise the total cost. Leaving a need unserved is allowed, at its penalty.

### 3a. Greedy (the baseline we compare against)

**What.** Take the most urgent need first and give it the cheapest free vehicle; repeat. It is fast
and intuitive, and it is what a busy operator does by hand.

**Why it is not enough.** Greedy never revisits a choice. Giving the urgent task the *cheapest*
vehicle can take away the *only* vehicle that could do another task.

**Worked example.**

| | ROVER-A | ROVER-B |
|---|---|---|
| P1 medical run | cost 10 | cost 12 |
| P2 ammo run | cost 20 | infeasible (battery too low for the round trip) |

- **Greedy:** P1 gets ROVER-A (10). P2 has no vehicle left → unserved (5,000). **Total 5,010.**
- **Optimal:** P1 gets ROVER-B (12), P2 gets ROVER-A (20). **Total 32.** Both tasks are done, and
  the medical run is only 2 minutes slower.

In the 03:10 storyline the two spare UGVs are identical, so greedy and the optimum coincide;
SHEPHERD shows both costs on every plan ("HOW THIS PLAN WAS CHOSEN") so the audience can see when
they differ.

**References.**
- Cormen, T. H., Leiserson, C. E., Rivest, R. L., & Stein, C. (2009). *Introduction to Algorithms* (3rd ed.), ch. 16 "Greedy Algorithms". MIT Press.
- Gerkey, B. P., & Matarić, M. J. (2004). A formal analysis and taxonomy of task allocation in multi-robot systems. *The International Journal of Robotics Research*, 23(9), 939–954.

### 3b. Branch and bound (what SHEPHERD uses)

**What.** A depth-first search over every combination of choices ("ROVER-5 takes the ammo, or
ROVER-6 does, or nobody"), which skips whole branches that provably cannot beat the best plan found
so far. The result is the **exact optimum** under the cost model, not an approximation.

**How it prunes.**
1. Needs are ordered **most-constrained first** (fewest feasible vehicles), so dead ends appear early.
2. Options are tried **cheapest first**, so a good plan is found quickly and sets a tight bound.
3. **Bound:** for the needs not yet decided, add each one's cheapest option, ignoring vehicle
   conflicts. This optimistic estimate never exceeds the real remaining cost. If
   `cost so far + bound ≥ best plan so far`, the branch is cut.

**Size.** With *n* needs and *k* candidate vehicles each, there are up to (k + 1)ⁿ plans. Pruning
visits a small fraction: in PLAN D (3 problems, 24 possible plans) the search finishes in about
10 ms. Every proposal reports the search space size, the nodes visited and the plan cost against greedy.

**Ranked costs.** Costs are vectors (deadlines, value, cost) compared lexicographically. Sums of vectors keep that
order, so the optimistic bound stays valid and the search stays exact.

**Exactness is tested:** on 300 random instances branch and bound returns the same optimum as brute-force
enumeration, and every reported plan cost equals the sum of its parts.

**Code.** `apps/server/src/planner.ts` → `branchAndBound()`, `hungarianChoice()`, `greedyChoice()`, `priorityRuleChoice()`.

**References.**
- Land, A. H., & Doig, A. G. (1960). An automatic method of solving discrete programming problems. *Econometrica*, 28(3), 497–520.
- Lawler, E. L., & Wood, D. E. (1966). Branch-and-bound methods: A survey. *Operations Research*, 14(4), 699–719.
- Kuhn, H. W. (1955). The Hungarian method for the assignment problem. *Naval Research Logistics Quarterly*, 2(1–2), 83–97.
- Munkres, J. (1957). Algorithms for the assignment and transportation problems. *Journal of the Society for Industrial and Applied Mathematics*, 5(1), 32–38.

### 3c. Large fleets: the Hungarian method (exact, polynomial)

Branch and bound can explode when many vehicles are nearly identical (with 200 vehicles one plan visited
981 million nodes). It now has a **node budget** (150,000); beyond it SHEPHERD solves the same problem with the
**Hungarian method** (Kuhn–Munkres), which finds the exact optimum of a one-to-one assignment in O(n²m): needs are
rows, vehicles plus one "leave unserved" column per need are columns. The ranked vectors become one number with
**dominating weights** (one unit of a higher component outweighs the largest possible total of all lower ones),
which keeps the lexicographic optimum. Tested equal to exact search on 300 random ranked instances. Coupled steps
(return-and-take-over) are generated before the assignment, so they stay valid.

**Measured** (worst case: 8 battery faults + 6 requests + jamming at once): 14 vehicles 62 ms, 50 vehicles 165 ms
(Hungarian), 200 vehicles 142 ms (it was 1.2 s before route caching, candidate pre-filter and the grid index).
The 200-vehicle storyline plans each problem in 14–28 ms.

### 3d. Roadmap (iteration 2)

- **Planning over time:** several tasks per vehicle in sequence, loading/charging times, dependencies, a rolling
  horizon with a cost for changing approved plans. This is a vehicle routing problem with time windows (VRPTW);
  exact for small instances, heuristics (e.g. large neighbourhood search) beyond.
- **Decentralised allocation** when vehicles must decide among themselves under degraded comms: auction or
  consensus algorithms.

**References.**
- Solomon, M. M. (1987). Algorithms for the vehicle routing and scheduling problems with time window constraints. *Operations Research*, 35(2), 254–265.
- Toth, P., & Vigo, D. (Eds.) (2014). *Vehicle Routing: Problems, Methods, and Applications* (2nd ed.). SIAM.
- Bertsekas, D. P. (1988). The auction algorithm: A distributed relaxation method for the assignment problem. *Annals of Operations Research*, 14(1), 105–123.
- Choi, H.-L., Brunet, L., & How, J. P. (2009). Consensus-based decentralized auctions for robust task allocation. *IEEE Transactions on Robotics*, 25(4), 912–926.

---

## 4. Replanning and human control

- **Event-driven.** The planner runs on every change (battery fault, lost link, jamming, new
  request) and every 20 s of mission time. Undecided proposals are **re-planned jointly** with new
  problems, so the operator always sees one optimal plan for everything still open.
- **Debounce.** Units that lose contact within 20 s of each other are grouped, so one relay is
  placed for all of them.
- **Overrides become constraints.** "Route under observation" adds × 25 to those road edges in A\*;
  "don't use this vehicle" removes it from the options. The planner re-plans immediately and states
  the cost of the override (e.g. "+26 min vs. the flagged route").
- **Explainability.** Every solution is written as *problem → why → solution*, with the numbers
  behind it, the alternatives considered and their extra cost, and what happens if it is rejected.
- **Known blockages re-route ahead of time.** When a crater or "bridge out" is reported on a rover's route, it is
  re-routed before it gets there; if it can't afford the detour, another vehicle takes the load and it turns back.
- **Decide-by times.** Each waiting decision says how long it stays valid ("decide by 03:16: after that ROVER-3 can
  no longer get home"; "after that ROVER-6 can't make the 04:30 deadline"); the queue is sorted by them.
- **What if.** For the top alternatives of each decision the planner re-plans with that choice enforced and shows
  the whole-plan consequence ("1 more urgent deadline missed; the medical 42 min later; plan cost +2567").
- **Re-checked before acting.** Waiting plans are re-validated every cycle and at approval; a plan that is no
  longer feasible is withdrawn and re-planned, never executed.
- **Delegated authority.** The operator chooses: ask for everything, let SHEPHERD act on routine problems (nothing
  given up) and ask on trade-offs, or act and report. Raising the level never approves plans already waiting.
- **Nothing executes without approval** (or the authority the operator delegated), except vehicle-level safety
  behaviour (lost-link hold, bingo-energy return, wind-limit return), which is the vehicle's own autopilot.

**Reference.**
- NATO (2021). *Summary of the NATO Artificial Intelligence Strategy*, Principles of Responsible Use (lawfulness, responsibility and accountability, explainability and traceability, reliability, governability, bias mitigation).

---

## 5. Evaluation: does a planner choice improve the outcome?

`runScenario()` (`apps/server/test/harness.ts`) plays a scenario from `data/scenarios/eval/` to the end with a given
strategy and measures deliveries done, deadlines met and missed (primary ones separately), value delivered, fleet
energy used, reassignments, stranded vehicles and compute time. Strategies compared on identical information:
**optimal** (branch and bound / Hungarian on the ranked objective), **greedy**, and a **priority rule** (highest
priority first, soonest vehicle). Scenarios are split into a *tuning* set and an *evaluation* set that must not be
used to adjust weights.

**First result, stated honestly:** on the six current scenarios the three strategies reach almost the same outcome.
With six rovers and a few problems at a time there is little competition for vehicles, so the obvious choice is
usually the optimal one. The optimiser matters under scarcity (fewer free vehicles than urgent tasks, vehicles in
different places, tight deadlines), which is what the stress scenarios have to show.

---

## 6. Supporting algorithms

| Where | Algorithm | Reference |
|---|---|---|
| Distances and bearings on the map | Haversine formula | Sinnott, R. W. (1984). Virtues of the haversine. *Sky and Telescope*, 68(2), 159. |
| River and border geometry | Douglas–Peucker line simplification | Douglas, D. H., & Peucker, T. K. (1973). Algorithms for the reduction of the number of points required to represent a digitized line or its caricature. *Cartographica*, 10(2), 112–122. |
| MGRS grid on the map | Transverse Mercator (UTM) series | Snyder, J. P. (1987). *Map Projections: A Working Manual*. USGS Professional Paper 1395. |
| Terrain height under vehicles | Bilinear interpolation of Terrarium DEM tiles | AWS Terrain Tiles (Mapzen), open data. |
| Recon freshness | Coverage grid (~650 m cells) stamped by recon aircraft | — |
| Aircraft return decision | "Bingo energy": energy to fly home + 5% reserve, floor 15% | Standard aviation practice (bingo fuel). |
| Search pattern | Boustrophedon ("lawnmower") coverage path, lines spaced by the sensor footprint | Choset, H. (2001). Coverage for robotics – A survey of recent results. *Annals of Mathematics and Artificial Intelligence*, 31, 113–126. |
| Nearest road to a vehicle | Uniform grid spatial index, ring search | Samet, H. (2006). *Foundations of Multidimensional and Metric Data Structures*. Morgan Kaufmann. |
| Wind on aircraft | Ground speed = airspeed + along-track wind component | Standard navigation (wind triangle). |
