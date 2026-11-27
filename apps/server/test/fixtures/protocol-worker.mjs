import { parentPort } from "node:worker_threads";
let counter = 0;
parentPort.on("message", (request) => {
  const mode = request.triggers[0];
  if (mode === "hang") return;
  if (mode === "exit") process.exit(9);
  if (mode === "null") { parentPort.postMessage(null); return; }
  const reply = {
    id: request.id, events: [], intents: [],
    plan: { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: null },
    checkpoint: { counter: ++counter, restored: request.checkpoint ?? null },
  };
  if (mode === "malformed") delete reply.plan.proposals;
  if (mode === "unknown-intent") reply.intents = [{ kind: "unsupported", vehicle: "ROVER-1" }];
  if (mode === "malformed-events") reply.events = [null];
  if (mode === "wrong-id") reply.id += 100;
  parentPort.postMessage(reply);
});
