# How SHEPHERD decides: algorithms and references

SHEPHERD turns a changing situation into a plan in four steps. Each step uses a well-established
algorithm; this document explains what each one does, why we chose it, and where it lives in the code.

```
 situation ──► 1. detect problems ──► 2. options + cost ──► 3. optimal plan ──► 4. explain ──► operator
 (reports)     (energy, comms, tasks)   (A* routes, energy)   (branch & bound)    (problem/why/solution)
```

All planning uses the **operator's picture**: the last telemetry each vehicle sent. It never
uses ground truth, so a vehicle out of contact is planned from its last known position.

---

## 1. Shortest paths on the road network: A\*

**What.** A\* finds the least-cost path in a graph by expanding nodes in order of
`g(n) + h(n)`: the cost so far plus an estimate of the cost to the goal. If the estimate never
over-estimates the true cost (it is *admissible*), the first path that reaches the goal is optimal.

**In SHEPHERD.**
- Graph: 8,396 junctions and 10,256 road segments (≈ 4,000 km) built from OpenStreetMap.
- Edge cost = travel time = length ÷ speed for that road class (tracked UGV: 20 km/h on main
  roads, 10 km/h on forest tracks), multiplied by an **edge factor**:
  - × 25 on roads the operator flagged as "under observation" (an override),
  - × 1.6 on roads not scouted in the last 30 minutes, for urgent (P1/P2) deliveries.
- Heuristic: straight-line distance ÷ the fastest possible speed. It never over-estimates, so the
  route is optimal for the cost.
- Typical query: 2–6 ms on the full corridor.

**Code.** `apps/server/src/roads.ts` → `Roads.route()`.

**References.**
- Hart, P. E., Nilsson, N. J., & Raphael, B. (1968). A formal basis for the heuristic determination of minimum cost paths. *IEEE Transactions on Systems Science and Cybernetics*, 4(2), 100–107.
- Dijkstra, E. W. (1959). A note on two problems in connexion with graphs. *Numerische Mathematik*, 1, 269–271. (A\* with h = 0.)

---

## 2. Options and the cost model

For every **need** (a delivery that needs a vehicle, or a group of units that needs a radio relay)
SHEPHERD lists every vehicle that could do it, with a feasibility check and a **cost** in
minute-equivalents.

**Feasibility** (an option is dropped if any fails):
- capability (cargo for deliveries, relay radio for relays), radio contact, not excluded by the operator;
- energy: a UGV must be able to drive there **and back** with a 3% reserve;
  an aircraft must reach the relay point, stay at least 20 min, and still have **bingo energy**
  (enough to fly home plus 5% reserve);
- the relay point must be within radio range of the FSP;
- a vehicle busy with another task can only be taken if the new task is at least two priority levels
  more urgent (preemption).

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

**Code.** `apps/server/src/planner.ts` → `deliveryOptions()`, `relayOptions()`.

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

**Why not just the Hungarian method?** For a pure one-to-one assignment, the Hungarian method finds
the optimum in polynomial time and would be the right tool at large scale. Our problem adds side
rules (preemption only across two priority levels, "leave unserved" with priority-dependent
penalties, coupled steps such as return-and-take-over). Branch and bound handles these directly,
and at hackathon fleet sizes it is exact and fast.

**Code.** `apps/server/src/planner.ts` → `branchAndBound()`, `greedyCost()`.

**References.**
- Land, A. H., & Doig, A. G. (1960). An automatic method of solving discrete programming problems. *Econometrica*, 28(3), 497–520.
- Lawler, E. L., & Wood, D. E. (1966). Branch-and-bound methods: A survey. *Operations Research*, 14(4), 699–719.
- Kuhn, H. W. (1955). The Hungarian method for the assignment problem. *Naval Research Logistics Quarterly*, 2(1–2), 83–97.
- Munkres, J. (1957). Algorithms for the assignment and transportation problems. *Journal of the Society for Industrial and Applied Mathematics*, 5(1), 32–38.

### 3c. Scaling to brigade size (roadmap)

Exact search grows exponentially with the number of simultaneous needs. For 50–200 vehicles the
plan is to:
- split the area into clusters and solve each exactly (problems in different areas rarely compete
  for the same vehicle);
- switch to the Hungarian method for pure assignments, or to an **auction / consensus** algorithm
  when vehicles must decide among themselves under degraded comms.

**References.**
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
- **Nothing executes without approval**, except vehicle-level safety behaviour (lost-link hold,
  bingo-energy return), which is the vehicle's own autopilot, not SHEPHERD.

**Reference.**
- NATO (2021). *Summary of the NATO Artificial Intelligence Strategy*, Principles of Responsible Use (lawfulness, responsibility and accountability, explainability and traceability, reliability, governability, bias mitigation).

---

## 5. Supporting algorithms

| Where | Algorithm | Reference |
|---|---|---|
| Distances and bearings on the map | Haversine formula | Sinnott, R. W. (1984). Virtues of the haversine. *Sky and Telescope*, 68(2), 159. |
| River and border geometry | Douglas–Peucker line simplification | Douglas, D. H., & Peucker, T. K. (1973). Algorithms for the reduction of the number of points required to represent a digitized line or its caricature. *Cartographica*, 10(2), 112–122. |
| MGRS grid on the map | Transverse Mercator (UTM) series | Snyder, J. P. (1987). *Map Projections: A Working Manual*. USGS Professional Paper 1395. |
| Terrain height under vehicles | Bilinear interpolation of Terrarium DEM tiles | AWS Terrain Tiles (Mapzen), open data. |
| Recon freshness | Coverage grid (~650 m cells) stamped by recon aircraft | — |
| Aircraft return decision | "Bingo energy": energy to fly home + 5% reserve, floor 15% | Standard aviation practice (bingo fuel). |
