import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once, EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import type { ServerMessage, CoordinationState } from "@shepherd/shared";
import { scenarioFixture } from "./scenario-builder-fixture";

test("two simultaneous operators: assign, propose, consent, exclusive execution, reconnect, return and reset", { timeout: 45000 }, async (t) => {
  const fixture = scenarioFixture(t);
  const child = spawn(process.execPath, ["--import", "tsx", "apps/server/src/index.ts"], {
    cwd: fileURLToPath(new URL("../../../", import.meta.url)), windowsHide: true,
    env: { ...process.env, PORT: "0", SHEPHERD_MODE: "multi-demo", SHEPHERD_COT_URL: "", SHEPHERD_REVIEW_DIR: fixture.directory + "/reviews" }, stdio: ["ignore", "pipe", "pipe"],
  });
  const peers: WebSocket[] = []; let diagnostics = "";
  child.stderr.on("data", (data) => diagnostics += String(data));
  t.after(async () => { peers.forEach((p) => p.close()); if (child.exitCode === null) { const done = once(child, "exit"); child.kill(); await done; } });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(diagnostics || "No server")), 10000);
    child.once("error", reject); child.stdout.on("data", (data) => { const match = /SHEPHERD game on http:\/\/[^\s]+:(\d+)/.exec(String(data)); if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
  });
  async function peer(actor: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?demo=${actor}`); peers.push(ws);
    const events = new EventEmitter(); const messages: ServerMessage[] = []; let session = "";
    ws.onmessage = (event) => { const message = JSON.parse(String(event.data)); if (message.type === "init") session = message.session; messages.push(message); events.emit("update"); };
    const wait = (predicate: (message: ServerMessage) => boolean, after = 0): Promise<ServerMessage> => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { events.off("update", check); reject(new Error(`Missing ${actor} update: ${JSON.stringify(messages.slice(-2))} ${diagnostics}`)); }, 10000);
      const check = () => { const found = messages.slice(after).find(predicate); if (found) { clearTimeout(timer); events.off("update", check); resolve(found); } };
      events.on("update", check); check();
    });
    await wait((m) => m.type === "init");
    return { ws, messages, wait, send: (message: object) => { const index = messages.length; ws.send(JSON.stringify({ ...message, session })); return index; },
      state: () => { const m = [...messages].reverse().find((m) => m.type === "plan" || m.type === "init"); return (m as any).plan.coordination as CoordinationState; } };
  }
  const supervisor = await peer("supervisor"), a = await peer("operator-a"), b = await peer("operator-b"), instructor = await peer("instructor");
  let marker = instructor.send({ type: "setSpeed", speed: 0 }); await instructor.wait((m) => m.type === "tick" && m.speed === 0, marker);
  const forbidden = a.send({ type: "reset" }); await a.wait((m) => m.type === "error" && /exercise control/.test(m.message), forbidden);
  marker = supervisor.send({ type: "assign-control", requestId: "assign-b", vehicle: "HAWK-2", operator: "operator-b", revision: 0, reason: "B's fleet" });
  await supervisor.wait((m) => m.type === "plan" && m.plan.coordination?.controls.some((c) => c.vehicle === "HAWK-2" && c.owner === "operator-b") === true, marker);
  marker = instructor.send({ type: "inject", injection: { kind: "search-request", center: [25.16, 54.43], radiusM: 200, priority: 1, label: "Multi-operator search" } });
  const injected = await instructor.wait((m) => m.type === "plan" && m.plan.tasks.some((t) => t.label.includes("Multi-operator search")), marker);
  const task = (injected as any).plan.tasks.find((t: any) => t.label.includes("Multi-operator search"));
  await supervisor.wait((m) => m.type === "plan" && m.plan.coordination?.missions.some((m) => m.task === task.id) === true);
  supervisor.send({ type: "assign-mission", requestId: "task-a", task: task.id, operator: "operator-a", revision: 0, reason: "A's urgent task" });
  await a.wait((m) => m.type === "plan" && m.plan.coordination?.missions.some((m) => m.task === task.id && m.operator === "operator-a") === true);
  // Wait for the last assignment snapshot; loan review runs through the real worker.
  const request = { type: "request-loan", requestId: "loan-a", vehicle: "HAWK-2", task: task.id, purpose: "mission", durationS: 7200, revision: a.state().revision, reason: "No owned search aircraft" };
  marker = a.send(request);
  const requested = await a.wait((m) => m.type === "plan" && m.plan.coordination?.loans.length === 1, marker);
  const loan = (requested as any).plan.coordination.loans[0];
  assert.equal(loan.status, "requested"); assert.deepEqual(loan.accepted, ["operator-a"]);
  marker = a.send(request); await a.wait((m) => m.type === "plan" && m.plan.coordination?.loans.length === 1, marker);
  b.send({ type: "decide-loan", requestId: "b-consent", loan: loan.id, revision: 0, action: "accept", reason: "Lender impact reviewed" });
  const activated = await a.wait((m) => m.type === "plan" && m.plan.coordination?.loans.some((l) => l.id === loan.id && l.status === "active") === true);
  assert.equal((activated as any).plan.coordination.controls.find((c: any) => c.vehicle === "HAWK-2").controller, "operator-a");
  marker = b.send({ type: "group-command", requestId: "owner-cannot-command", vehicles: ["HAWK-2"], action: "rtb" });
  await b.wait((m) => m.type === "error" && /another operator/.test(m.message), marker);
  a.ws.close(); const reconnected = await peer("operator-a");
  assert.equal(reconnected.state().loans.find((l) => l.id === loan.id)?.status, "active");
  const fleetBefore = await (await fetch(`http://127.0.0.1:${port}/api/fleet`)).json();
  const currentLoan = reconnected.state().loans.find((l) => l.id === loan.id)!;
  marker = b.send({ type: "decide-loan", requestId: "return", loan: loan.id, revision: currentLoan.revision, action: "return", reason: "Owner recalls responsibility" });
  await b.wait((m) => m.type === "plan" && m.plan.coordination?.loans.some((l) => l.status === "returned") === true, marker);
  assert.deepEqual((await (await fetch(`http://127.0.0.1:${port}/api/fleet`)).json()).vehicles, fleetBefore.vehicles);
  marker = reconnected.send({ type: "group-command", requestId: "borrower-expired", vehicles: ["HAWK-2"], action: "rtb" });
  await reconnected.wait((m) => m.type === "error" && /another operator/.test(m.message), marker);
  const review = await (await fetch(`http://127.0.0.1:${port}/api/after-action`)).json();
  assert.ok(review.coordination.audit.some((e: any) => e.action === "loan-transfer" && e.actor === "operator-a"));
  marker = instructor.send({ type: "reset" }); await instructor.wait((m) => m.type === "init" && m.plan.coordination?.loans.length === 0, marker);
  assert.equal(instructor.state().controls.every((c) => c.owner === null && c.controller === "supervisor"), true);
});
