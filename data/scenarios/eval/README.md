# Evaluation scenarios

Repeatable event sequences on top of a base scenario, used to compare planning strategies on identical
information. **`tuning`** scenarios may be used to adjust weights; **`evaluation`** scenarios must not be (keep them
for the final comparison).

Format (`*.json`):

```json
{
  "name": "Short name", "set": "tuning" | "evaluation", "description": "What it tests",
  "base": "lt-brigade45-0310",        // data/scenarios/<base>.json
  "keepScript": true,                  // keep the base scenario's scripted events (03:10, 03:13, 03:17)
  "until": "05:00",                    // local time to stop
  "objective": { ... },                // optional override of the base objective (see ObjectiveSchema)
  "events": [ { "at": "03:05", "injection": { "kind": "battery", "vehicle": "ROVER-1", "energy": 0.2 } } ]
}
```

`injection` is any Injector Engine inject (`Injection` in `packages/shared/src/types.ts`).
Run one with `runScenario()` from `apps/server/test/harness.ts`.
