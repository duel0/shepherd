import { parentPort } from "node:worker_threads";
parentPort.on("message", () => {
  // An intentionally hung calculation must never block the monitoring event loop.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
