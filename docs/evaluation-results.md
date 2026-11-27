| Scenario | Strategy | Primary met/missed | Deliveries | Deadlines met/missed | Energy (batteries) | Reassignments | Reported compute ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| eval-blackout-wind | priority-rule | 0/1 | 4/6 | 0/2 | 9.747 | 0 | 83.7 |
| eval-blackout-wind | greedy | 0/1 | 4/6 | 0/2 | 9.995 | 0 | 59.2 |
| eval-blackout-wind | optimal | 0/1 | 4/6 | 0/2 | 9.995 | 0 | 60.2 |
| eval-mass-casualty | priority-rule | 2/2 | 5/8 | 2/2 | 9.259 | 3 | 437.7 |
| eval-mass-casualty | greedy | 2/2 | 5/8 | 2/2 | 9.259 | 3 | 427.4 |
| eval-mass-casualty | optimal | 2/2 | 5/8 | 2/2 | 9.118 | 3 | 431.9 |
| eval-swarm-failure | priority-rule | 1/1 | 3/7 | 1/2 | 11.566 | 6 | 242.1 |
| eval-swarm-failure | greedy | 1/1 | 3/7 | 1/2 | 11.566 | 6 | 241.3 |
| eval-swarm-failure | optimal | 1/1 | 3/7 | 1/2 | 11.568 | 6 | 233.7 |

Tiny assignment: scarce vehicle (5 exhaustive feasible leaves)

| Strategy | Primary missed | Value lost | Cost |
| --- | --- | --- | --- |
| priority-rule | 0 | 40 | 5010 |
| greedy | 0 | 40 | 5010 |
| cost-only optimum | 0 | 0 | 32 |
| ranked planner | 0 | 0 | 32 |
| exhaustive reference | 0 | 0 | 32 |

Tiny assignment: deadline versus cheap late plan (7 exhaustive feasible leaves)

| Strategy | Primary missed | Value lost | Cost |
| --- | --- | --- | --- |
| priority-rule | 1 | 0 | 4 |
| greedy | 0 | 0 | 102 |
| cost-only optimum | 1 | 0 | 4 |
| ranked planner | 0 | 0 | 102 |
| exhaustive reference | 0 | 0 | 102 |

Same scenario data, scripted disturbances, ask-all authority and immediate approval policy. Strategies lead to different subsequent observations through their own actions.

Reported compute time sums proposal solveMs. The current harness planner also runs branch and bound for baseline strategies. These timings do not establish isolated solver speed or live worker latency.

These are in-process harness runs. The harness constructs the planner on the authoritative Simulation, unlike the live worker mirror. Results do not establish observed-only isolation or live-path equivalence.
