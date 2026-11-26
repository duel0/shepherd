import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EventEmitter, once } from "node:events";
import type { ServerMessage } from "@shepherd/shared";

test("live protocol: pause, fast-forward, acknowledge, approve, confirm and reset", { timeout: 30_000 }, async () => {
  // Disposable server on a random port: never alters the player's running game.
  const child = spawn(process.execPath, ["--import", "tsx", "apps/server/src/index.ts"], {
    cwd: fileURLToPath(new URL("../../../", import.meta.url)),
    env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let diagnostics = "";
  child.stderr.on("data", (data) => diagnostics += String(data));
  let socket: WebSocket | undefined;
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${diagnostics}`)), 10_000);
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${diagnostics}`)); });
      child.stdout.on("data", (data) => {
        const match = /SHEPHERD game on http:\/\/[^\s]+:(\d+)/.exec(String(data));
        if (match) { clearTimeout(timer); resolve(Number(match[1])); }
      });
    });
    const messages: ServerMessage[] = [];
    const updates = new EventEmitter();
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.onmessage = (event) => { messages.push(JSON.parse(String(event.data))); updates.emit("message"); };
    const waitFor = (predicate: (m: ServerMessage) => boolean): Promise<ServerMessage> => new Promise((resolve, reject) => {
      const check = () => {
        const result = messages.find(predicate);
        if (result) { clearTimeout(timer); updates.off("message", check); resolve(result); }
      };
      const timer = setTimeout(() => { updates.off("message", check); reject(new Error(`Expected message missing: ${diagnostics}\n${JSON.stringify(messages.slice(-3))}`)); }, 10_000);
      updates.on("message", check); check();
    });
    const first = await waitFor((m) => m.type === "init");
    const session = first.session;
    const send = (message: object) => socket!.send(JSON.stringify({ ...message, session }));
    send({ type: "setSpeed", speed: 0 });
    await waitFor((m) => m.type === "tick" && m.speed === 0);
    send({ type: "seek", t: 1260 });
    const pending = await waitFor((m) => m.type === "plan" && m.plan.proposals.some((p) => p.changes.some((c) => c.status === "pending")));
    assert.equal(pending.type, "plan");
    if (pending.type !== "plan") throw new Error("Expected plan");
    const anomaly = await waitFor((m) => m.type === "monitor" && m.monitor.anomalies.some((a) => a.state === "open"));
    if (anomaly.type !== "monitor") throw new Error("Expected monitoring state");
    const id = anomaly.monitor.anomalies.find((a) => a.state === "open")!.id;
    send({ type: "acknowledge-anomaly", id });
    await waitFor((m) => m.type === "monitor" && m.monitor.anomalies.some((a) => a.id === id && a.state === "acknowledged"));
    const proposal = pending.plan.proposals.find((p) => p.changes.some((c) => c.status === "pending"))!;
    send({ type: "approve-all", proposalId: proposal.id });
    await waitFor((m) => m.type === "plan" && m.plan.proposals.some((p) => p.changes.some((c) => c.execution?.state === "confirmed")));
    send({ type: "setSpeed", speed: "invalid" });
    await waitFor((m) => m.type === "error" && m.message === "Invalid command");
    send({ type: "reset" });
    const reset = await waitFor((m) => m.type === "init" && m.session !== session);
    send({ type: "setSpeed", speed: 120 }); // old session must fail
    await waitFor((m) => m.type === "error" && m.message.startsWith("Session changed"));
    await waitFor((m) => m.type === "tick" && m.session === reset.session && m.speed === 0);
    for (let i = 1; i < messages.length; i++) if (messages[i].session === messages[i - 1].session) assert.ok(messages[i].seq! > messages[i - 1].seq!);
  } finally {
    socket?.close();
    if (child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  }
});
