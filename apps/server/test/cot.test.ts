import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { once } from "node:events";
import type { Change, PlanState } from "@shepherd/shared";
import { createWorld } from "../src/world";
import { CotFeed, xml } from "../src/integration/cot";
import { CotExporter, cotDestination } from "../src/integration/cot-exporter";

const plan = (changes: Change[] = []): PlanState => ({ tasks: [], zones: [], constraints: [], nextScriptT: null, proposals: changes.length ? [{
  id: "p", label: "test", createdT: 0, solveMs: 0, triggers: [], issues: [], changes,
  search: { method: "test", needs: 1, plansEvaluated: 1, possiblePlans: 1, nodes: 1, cost: 0, greedyCost: 0 },
}] : [] });
const change = (state: Change["execution"]): Change => ({
  id: "c", kind: "assign", vehicle: "ROVER-1", title: 'Deliver "medical" & batteries', summary: "test", reasons: [], alternatives: [], ifRejected: "wait", status: "approved", decidedT: 5,
  path: [[25.1, 54.4], [25.2, 54.3]], execution: state,
});

test("CoT exports observed positions, escapes XML and preserves lost-contact expiry", () => {
  const { sim } = createWorld();
  const vehicle = sim.snapshot()[0];
  const feed = new CotFeed();
  const now = Date.parse("2026-11-27T12:00:00Z");
  let snapshot = { session: "one", t: 0, vehicles: [vehicle], plan: plan() };
  const initial = feed.build(snapshot, now)[0];
  assert.match(initial, new RegExp(`lat="${vehicle.pos[1]}" lon="${vehicle.pos[0]}"`));
  assert.match(initial, /hae="9999999"/);
  assert.match(initial, /stale="2026-11-27T12:01:00.000Z"/);
  assert.match(initial, /SIMULATED/);
  vehicle.contact = false;
  vehicle.order = 'Hold <route> & "wait"';
  snapshot.t = 120;
  const lost = feed.build(snapshot, now + 120_000)[0];
  assert.match(lost, /time="2026-11-27T12:00:00.000Z"/);
  assert.match(lost, /stale="2026-11-27T12:01:00.000Z"/, "a repeated LKP must not become fresh");
  assert.match(lost, /LAST KNOWN POSITION/);
  assert.match(lost, /Hold &lt;route&gt; &amp; &quot;wait&quot;/);
  assert.doesNotMatch(lost, /<track /);
  assert.equal(xml("\u0001<&\"'>"), "&lt;&amp;&quot;&apos;&gt;");
  // Hidden movement is not used by the feed.
  sim.vehicles[0].state.pos = [0, 0];
  assert.doesNotMatch(lost, /lat="0" lon="0"/);
  vehicle.contact = true;
  assert.match(feed.build(snapshot, now + 180_000)[0], /time="2026-11-27T12:03:00.000Z"/);
  vehicle.contact = false;
  snapshot = { ...snapshot, session: "two", t: 30 };
  const reset = feed.build(snapshot, now + 240_000)[0];
  assert.match(reset, /uid="SHEPHERD-two-/);
  assert.match(reset, /time="2026-11-27T12:03:30.000Z"/, "reset must not reuse a previous session's observation clock");
});

test("CoT route export requires approval and command acceptance; superseded routes expire", () => {
  const feed = new CotFeed(), now = Date.now();
  const build = (changes: Change[]) => feed.build({ session: "s", t: 5, vehicles: [], plan: plan(changes) }, now);
  for (const state of ["approved", "sent", "failed", "unknown", "completed"] as const) {
    assert.equal(build([change({ state, updatedT: 5 })]).length, 0, state);
  }
  const accepted = change({ state: "confirmed", updatedT: 5 });
  const route = build([accepted])[0];
  assert.match(route, /type="b-m-r"/);
  assert.match(route, /point="54.4,25.1"/);
  assert.match(route, /point="54.3,25.2"/);
  assert.match(route, /approved and accepted/);
  assert.equal(build([{ ...accepted, status: "pending" }]).length, 0);
  assert.equal(build([accepted, { ...accepted, id: "new", decidedT: 6, kind: "rtb", path: undefined }]).length, 0);
});

test("CoT destinations reject unsupported protocols and credentials", () => {
  assert.deepEqual(cotDestination("udp://127.0.0.1:4242"), { protocol: "udp", host: "127.0.0.1", port: 4242 });
  assert.deepEqual(cotDestination("tcp://localhost:8087"), { protocol: "tcp", host: "localhost", port: 8087 });
  for (const url of ["https://host:443", "udp://host", "udp://user:pass@host:42", "udp://host:0", "udp://host:42/path"]) assert.throws(() => cotDestination(url));
});

test("CoT UDP transmits one complete XML event per datagram and bounds oversized messages", { timeout: 5000 }, async (t) => {
  const receiver = createSocket("udp4");
  receiver.bind(0, "127.0.0.1");
  await once(receiver, "listening");
  const exporter = new CotExporter({ protocol: "udp", host: "127.0.0.1", port: receiver.address().port });
  t.after(() => { exporter.close(); receiver.close(); });
  const received = once(receiver, "message");
  exporter.publish(['<event uid="test"/>', "x".repeat(65_000)]);
  const [bytes] = await received;
  assert.equal(String(bytes), '<event uid="test"/>\n');
  assert.equal(exporter.status().dropped, 1);
});

test("CoT TCP streams newline-separated XML without blocking on connection setup", { timeout: 5000 }, async (t) => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP port");
  const exporter = new CotExporter({ protocol: "tcp", host: "127.0.0.1", port: address.port });
  const connected = once(server, "connection");
  t.after(() => { exporter.close(); server.close(); });
  exporter.publish([]);
  const [socket] = await connected;
  t.after(() => socket.destroy());
  // Let the client's connect callback run before publishing a fresh snapshot.
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  const data = once(socket, "data");
  exporter.publish(['<event uid="one"/>', '<event uid="two"/>']);
  let text = "";
  const [first] = await data;
  text += String(first);
  while (text.split("\n").length < 3) { const [more] = await once(socket, "data"); text += String(more); }
  assert.equal(text, '<event uid="one"/>\n<event uid="two"/>\n');
  assert.equal(exporter.status().sent, 2);
});

test("an unused CoT exporter can close repeatedly", () => {
  const exporter = new CotExporter({ protocol: "udp", host: "127.0.0.1", port: 4242 });
  exporter.close(); exporter.close(); exporter.publish(["ignored"]);
});
