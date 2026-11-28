import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EventEmitter, once } from "node:events";
import { createSocket } from "node:dgram";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PlanState, ServerMessage } from "@shepherd/shared";
import { useStore } from "../../web/src/store";
import { scenarioFixture } from "./scenario-builder-fixture";

async function liveServer(t: TestContext, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "apps/server/src/index.ts"], {
    cwd: fileURLToPath(new URL("../../../", import.meta.url)),
    env: { ...process.env, PORT: "0", SHEPHERD_COT_URL: "", ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let diagnostics = "";
  child.stderr.on("data", (data) => diagnostics += String(data));
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.close();
    if (child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  });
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
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as ServerMessage;
    messages.push(message);
    useStore.getState().apply(message); // exercise the real client reducer, including init replacement
    updates.emit("message");
  };
  const waitFor = (predicate: (m: ServerMessage) => boolean, after = 0): Promise<ServerMessage> => new Promise((resolve, reject) => {
    const check = () => {
      const result = messages.slice(after).find(predicate);
      if (result) { clearTimeout(timer); updates.off("message", check); resolve(result); }
    };
    const timer = setTimeout(() => {
      updates.off("message", check);
      const state = useStore.getState();
      reject(new Error(`Expected message missing at t=${state.t}: ${diagnostics}\n${JSON.stringify({
        tasks: state.plan?.tasks.filter((task) => task.type === "deliver"),
        changes: state.plan?.proposals.flatMap((p) => p.changes.map((c) => ({ id: c.id, kind: c.kind, status: c.status, vehicle: c.vehicle, progress: c.progress, execution: c.execution }))),
        vehicles: state.vehicles.map((v) => ({ id: v.id, contact: v.contact, energy: v.energy, task: v.taskId })),
      })}`));
    }, 10_000);
    updates.on("message", check); check();
  });
  const first = await waitFor((m) => m.type === "init");
  const send = (message: object) => {
    const after = messages.length;
    socket!.send(JSON.stringify({ ...message, session: first.session }));
    return after;
  };
  const waitPlan = async (predicate: (plan: PlanState) => boolean, after = 0) => {
    const message = await waitFor((m) => m.type === "plan" && predicate(m.plan), after);
    if (message.type !== "plan") throw new Error("Expected plan");
    return message.plan;
  };
  const paused = send({ type: "setSpeed", speed: 0 });
  await waitFor((m) => m.type === "tick" && m.speed === 0, paused);
  return { send, waitFor, waitPlan, messages, port };
}

test("saved builder scenario launches through normal reset and invalid selection preserves the exercise", { timeout: 30_000 }, async (t) => {
  const fixture = scenarioFixture(t);
  const live = await liveServer(t, { SHEPHERD_SCENARIO_PROVIDER: "disabled", SHEPHERD_GENERATED_SCENARIO_DIR: fixture.generated });
  const session = useStore.getState().session!;
  const url = `http://127.0.0.1:${live.port}`;
  const headers = { "x-shepherd-session": session, "Content-Type": "application/json" };
  const base = await (await fetch(`${url}/api/scenario-builder/bases/${fixture.base.id}`, { headers })).json();
  const before = await (await fetch(`${url}/api/fleet`)).json();
  const response = await fetch(`${url}/api/scenario-builder/save`, { method: "POST", headers,
    body: JSON.stringify({ draft: { ...fixture.draft, baseHash: base.hash }, generationIds: [] }) });
  assert.equal(response.status, 200); const saved = await response.json();
  assert.deepEqual((await (await fetch(`${url}/api/fleet`)).json()).vehicles, before.vehicles);
  assert.equal((await (await fetch(`${url}/api/health`)).json()).session, session);
  assert.ok((await (await fetch(`${url}/api/scenarios`)).json()).scenarios.some((s: { id: string }) => s.id === saved.id));
  let after = live.send({ type: "reset", scenario: "unknown-scenario" });
  await live.waitFor((m) => m.type === "error" && /Unknown scenario/.test(m.message), after);
  assert.equal((await (await fetch(`${url}/api/health`)).json()).session, session);
  await live.waitFor((m) => m.type === "tick", after);
  after = live.send({ type: "reset", scenario: saved.id });
  const init = await live.waitFor((m) => m.type === "init" && m.scenario.id === saved.id, after);
  assert.equal(init.type, "init");
  if (init.type === "init") {
    assert.notEqual(init.session, session); assert.equal(init.scenario.name, fixture.draft.name);
    assert.equal(init.plan.nextScriptT, 60); assert.equal(init.vehicles.length, fixture.base.vehicles.length);
  }
  assert.equal((await fetch(`${url}/api/scenario-builder/config`, { headers })).status, 409);
});

test("live group orders return per-vehicle receipts, deduplicate retries and persist the review across reset", { timeout: 30_000 }, async (t) => {
  const live = await liveServer(t);
  const session = useStore.getState().session!;
  const order = { type: "group-command", requestId: "live-group-test", action: "rtb", vehicles: ["ROVER-1", "missing"] };
  let after = live.send(order);
  const first = await live.waitFor((m) => m.type === "group-result" && m.result.requestId === order.requestId, after);
  assert.equal(first.type, "group-result");
  if (first.type !== "group-result") throw new Error("Expected group receipt");
  assert.equal(first.result.results.find((r) => r.vehicle === "ROVER-1")!.state, "confirmed");
  assert.equal(first.result.results.find((r) => r.vehicle === "missing")!.state, "rejected");
  after = live.send(order);
  const duplicate = await live.waitFor((m) => m.type === "group-result" && m.result.requestId === order.requestId, after);
  assert.deepEqual(duplicate.type === "group-result" && duplicate.result, first.result);
  const base = `http://127.0.0.1:${live.port}`;
  const review = await (await fetch(`${base}/api/after-action`)).json();
  assert.equal(review.entries.filter((e: { requestId?: string }) => e.requestId === order.requestId).length, 2, "retry cannot execute or archive the same group twice");
  assert.equal(review.summary.approvedByOperator, 1);
  assert.equal(review.summary.operatorGroupOrders, 2);
  assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).plan.groupOrders, { confirmed: 1, rejected: 1 });
  assert.ok(review.brief.findings.some((f: { text: string }) => /rejected/.test(f.text)));
  const badSave = await fetch(`${base}/api/after-action/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: "stale" }) });
  assert.equal(badSave.status, 409);
  const saved = await fetch(`${base}/api/after-action/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session }) });
  assert.equal(saved.status, 200);
  after = live.send({ type: "reset" });
  await live.waitFor((m) => m.type === "init" && m.session !== session, after);
  const archived = await (await fetch(`${base}/api/reviews/${session}`)).json();
  assert.equal(archived.session, session);
  assert.equal(archived.entries.filter((e: { requestId?: string }) => e.requestId === order.requestId).length, 2);
  assert.ok((await (await fetch(`${base}/api/reviews`)).json()).reviews.some((r: { session: string }) => r.session === session));
  const current = await (await fetch(`${base}/api/after-action`)).json();
  assert.notEqual(current.session, session);
  assert.equal(current.entries.filter((e: { requestId?: string }) => e.requestId === order.requestId).length, 0);
});

test("live read API, example client and CoT feed expose observations and accepted routes", { timeout: 30_000 }, async (t) => {
  const udp = createSocket("udp4");
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  t.after(() => udp.close());
  const packets: string[] = [];
  const updates = new EventEmitter();
  udp.on("message", (data) => { packets.push(String(data)); updates.emit("packet"); });
  const waitPacket = (predicate: (xml: string) => boolean) => new Promise<string>((resolve, reject) => {
    const check = () => { const result = packets.find(predicate); if (result) { clearTimeout(timer); updates.off("packet", check); resolve(result); } };
    const timer = setTimeout(() => { updates.off("packet", check); reject(new Error("CoT packet missing")); }, 5000);
    updates.on("packet", check); check();
  });
  const live = await liveServer(t, { SHEPHERD_COT_URL: `udp://127.0.0.1:${udp.address().port}` });
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${live.port}${path}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const state = await get("/api/state");
  assert.equal(state.schema, "shepherd.state/v1");
  assert.equal(state.speed, 0);
  assert.deepEqual((await get("/api/fleet")).vehicles, state.vehicles);
  assert.deepEqual((await get("/api/tasks")).tasks, state.plan.tasks);
  assert.equal((await get("/api/plan")).session, state.session);
  assert.equal((await get("/api/integration")).cot.enabled, true);
  assert.ok(state.vehicles.every((v: object) => !("state" in v) && !("mode" in v)), "no authoritative simulator state in the API");
  await waitPacket((xml) => xml.includes('callsign="ROVER-1"'));
  assert.ok(!packets.some((xml) => xml.includes('type="b-m-r"')), "no proposed routes exported before approval");
  const example = await promisify(execFile)(process.execPath, ["scripts/example-client.mjs"], {
    cwd: fileURLToPath(new URL("../../../", import.meta.url)),
    env: { ...process.env, SHEPHERD_URL: `http://127.0.0.1:${live.port}` }, windowsHide: true,
  });
  assert.match(example.stdout, /no commands sent/);
  const after = live.send({ type: "seek", t: 1200 });
  const plan = await live.waitPlan((p) => p.proposals.some((proposal) => proposal.changes.some((c) => c.status === "pending")), after);
  const pending = plan.proposals.find((p) => p.changes.some((c) => c.status === "pending"))!;
  live.send({ type: "approve-all", proposalId: pending.id });
  const route = await waitPacket((xml) => xml.includes('type="b-m-r"'));
  assert.match(route, /approved and accepted/);
  assert.ok((await get("/api/integration")).cot.sent > 0);
});

test("live 03:10 storyline: unique client events, worker approvals and on-time observed delivery", { timeout: 60_000 }, async (t) => {
  const live = await liveServer(t);
  const changes = (plan: PlanState) => plan.proposals.flatMap((p) => p.changes);
  const seek = async (time: number) => {
    const after = live.send({ type: "seek", t: time });
    await live.waitFor((m) => m.type === "init" && m.t === time, after);
    // Wait beyond the snapshot to include event deltas, catching seek replay bugs.
    await live.waitFor((m) => m.type === "tick" && m.t === time, live.messages.length);
    const events = useStore.getState().events;
    assert.equal(new Set(events.map((e) => e.id)).size, events.length, `duplicate client events after seek to ${time}`);
    return after;
  };
  const approve = async (plan: PlanState) => {
    for (const proposal of plan.proposals.filter((p) => p.changes.some((c) => c.status === "pending"))) {
      const ids = proposal.changes.filter((c) => c.status === "pending").map((c) => c.id);
      const after = live.send({ type: "approve-all", proposalId: proposal.id });
      await live.waitPlan((p) => ids.every((id) => changes(p).some((c) => c.id === id && c.status === "approved" && ["confirmed", "completed"].includes(c.execution?.state ?? ""))), after);
    }
  };

  let after = await seek(1200); // 03:10 battery fault
  let plan = await live.waitPlan((p) => changes(p).some((c) => c.kind === "rtb" && c.vehicle === "ROVER-3" && c.status === "pending"), after);
  // capacity, cargo origin and real return routes: ROVER-6 takes the ammo, ROVER-5 stays free for the medical
  assert.ok(changes(plan).some((c) => c.kind === "assign" && c.vehicle === "ROVER-6"));
  await approve(plan);

  after = await seek(1401); // 03:13 jamming, plus lost-contact debounce
  plan = await live.waitPlan((p) => changes(p).some((c) => c.kind === "relay" && c.status === "pending"), after);
  assert.ok(changes(plan).some((c) => c.kind === "relay" && c.vehicle === "HAWK-2"));
  await approve(plan);

  after = await seek(1620); // 03:17 medical request
  plan = await live.waitPlan((p) => p.tasks.some((task) => task.priority === 1) && changes(p).some((c) => c.kind === "assign" && c.status === "pending"), after);
  const medical = plan.tasks.find((task) => task.priority === 1)!;
  const proposal = plan.proposals.find((p) => p.changes.some((c) => c.task === medical.id && c.status === "pending"))!;
  const change = proposal.changes.find((c) => c.task === medical.id && c.kind === "assign")!;
  assert.equal(change.vehicle, "ROVER-5");
  await approve(plan);
  const events = useStore.getState().events;
  for (const code of ["battery-fault", "jamming", "new-task"] as const) {
    assert.equal(events.filter((e) => e.code === code).length, 1, `${code} appears once in the client`);
  }

  after = await seek(6600); // 04:40: completion must be observed, not inferred from acceptance
  plan = await live.waitPlan((p) => p.tasks.some((task) => task.id === medical.id && task.status === "done")
    && changes(p).some((c) => c.id === change.id && c.execution?.state === "completed"), after);
  const done = plan.tasks.find((task) => task.id === medical.id)!;
  assert.ok(done.doneT !== undefined && done.doneT <= done.deadline!, "medical delivery meets its deadline");
  const completed = changes(plan).find((c) => c.id === change.id)!;
  assert.equal(completed.execution?.state, "completed");
  assert.equal(completed.progress?.state, "done");
  assert.ok(useStore.getState().vehicles.find((v) => v.id === "ROVER-3")!.energy > 0);
  const reviewResponse = await fetch(`http://127.0.0.1:${live.port}/api/after-action`);
  assert.equal(reviewResponse.status, 200);
  const review = await reviewResponse.json();
  assert.equal(review.schema, "shepherd.after-action/v1");
  assert.ok(review.entries.some((entry: { kind: string; title: string }) => entry.kind === "event" && entry.title.includes("battery")));
  assert.ok(review.entries.some((entry: { kind: string; changeId: string }) => entry.kind === "decision" && entry.changeId === change.id));
  assert.ok(review.entries.some((entry: { kind: string; title: string; changeId: string }) => entry.kind === "execution" && entry.changeId === change.id && entry.title.endsWith(": completed")));
  assert.ok(review.tasks.some((task: { id: string; status: string }) => task.id === medical.id && task.status === "done"));
  assert.equal(review.retention.droppedEntries, 0);
});

test("live route override produces a new route and dispatches only after approval", { timeout: 30_000 }, async (t) => {
  const live = await liveServer(t);
  const afterSeek = live.send({ type: "seek", t: 1620 });
  const plan = await live.waitPlan((p) => p.proposals.some((proposal) => proposal.changes.some((c) => c.task === "T-MED" && c.kind === "assign" && c.status === "pending")), afterSeek);
  const proposal = plan.proposals.find((p) => p.changes.some((c) => c.task === "T-MED" && c.status === "pending"))!;
  const change = proposal.changes.find((c) => c.task === "T-MED" && c.kind === "assign")!;
  const afterOverride = live.send({ type: "decide", proposalId: proposal.id, changeId: change.id, action: "reject", override: "avoid-route" });
  const revised = await live.waitPlan((p) => p.constraints.some((c) => c.kind === "avoid-route") && p.proposals.some((proposal) => proposal.changes.some((c) => c.task === "T-MED" && c.status === "pending")), afterOverride);
  const next = revised.proposals.find((p) => p.changes.some((c) => c.task === "T-MED" && c.status === "pending"))!;
  const assignment = next.changes.find((c) => c.task === "T-MED" && c.status === "pending")!;
  assert.notDeepEqual(assignment.path, change.path);
  assert.equal(assignment.execution, undefined, "an override cannot authorize the revised command");
  const afterApproval = live.send({ type: "approve-all", proposalId: next.id });
  await live.waitPlan((p) => p.proposals.some((proposal) => proposal.changes.some((c) => c.id === assignment.id && c.execution?.state === "confirmed")), afterApproval);
});

test("a second client does not append events already included in its snapshot", { timeout: 30_000 }, async (t) => {
  const live = await liveServer(t);
  const after = live.send({ type: "seek", t: 1620 });
  await live.waitPlan((p) => p.proposals.some((proposal) => proposal.changes.some((c) => c.status === "pending")), after);
  const second = new WebSocket(`ws://127.0.0.1:${live.port}/ws`);
  t.after(() => second.close());
  const ids = new Set<number>();
  const duplicates: number[] = [];
  let ticks = 0;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Second client did not receive ticks")), 5000);
    second.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.type === "init") {
        ids.clear();
        for (const event of message.events) ids.add(event.id);
      }
      if (message.type === "events") for (const event of message.events) {
        if (ids.has(event.id)) duplicates.push(event.id);
        ids.add(event.id);
      }
      if (message.type === "tick" && ++ticks >= 3) { clearTimeout(timer); resolve(); }
    };
  });
  assert.deepEqual(duplicates, []);
});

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
    const review = await (await fetch(`http://127.0.0.1:${port}/api/after-action`)).json();
    assert.equal(review.session, reset.session);
    assert.equal(review.proposals.length, 0, "reset cannot retain decisions from the previous mission");
    for (let i = 1; i < messages.length; i++) if (messages[i].session === messages[i - 1].session) assert.ok(messages[i].seq! > messages[i - 1].seq!);
  } finally {
    socket?.close();
    if (child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  }
});
