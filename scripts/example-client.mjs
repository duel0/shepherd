// Node 22+: read-only by default. Explicit approval: --approve <proposal-id>.
const args = process.argv.slice(2);
const approval = args[0] === "--approve" ? args[1] : undefined;
if (args.length && !approval) throw new Error("Usage: node scripts/example-client.mjs [--approve <proposal-id>]");
const base = process.env.SHEPHERD_URL ?? "http://127.0.0.1:8787";
const response = await fetch(new URL("/api/state", base));
if (!response.ok) throw new Error(`State request failed: ${response.status}`);
const snapshot = await response.json();
console.log(`Session ${snapshot.session}: ${snapshot.vehicles.length} vehicles, ${snapshot.plan.tasks.length} tasks`);
const url = new URL("/ws", base);
url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(url);
let session, plan, submitted = false;
const timeout = setTimeout(() => { console.error("No usable response within 10 seconds"); socket.close(); process.exitCode = 1; }, 10_000);
socket.onmessage = ({ data }) => {
  const message = JSON.parse(String(data));
  if (message.type === "init") { session = message.session; plan = message.plan; }
  if (message.type === "plan") plan = message.plan;
  if (message.type === "error") { console.error(message.message); process.exitCode = 1; socket.close(); }
  if (message.type === "tick" && !submitted) {
    if (!approval) { console.log(`Live at t=${message.t.toFixed(1)}s; no commands sent`); socket.close(); return; }
    if (!plan?.proposals.some((p) => p.id === approval && p.changes.some((c) => c.status === "pending"))) {
      console.error("Proposal is no longer pending. Review /api/plan before approving."); process.exitCode = 1; socket.close(); return;
    }
    socket.send(JSON.stringify({ type: "approve-all", proposalId: approval, session }));
    submitted = true;
  }
  if (submitted && message.type === "plan") {
    const proposal = message.plan.proposals.find((p) => p.id === approval);
    if (proposal && proposal.changes.every((c) => c.status !== "pending" && c.execution?.state !== "sent" && c.execution?.state !== "approved")) {
      console.log(JSON.stringify(proposal.changes.map((c) => ({ id: c.id, decision: c.status, execution: c.execution, progress: c.progress })), null, 2));
      socket.close();
    }
  }
};
socket.onclose = () => clearTimeout(timeout);
socket.onerror = () => { console.error("WebSocket connection failed"); process.exitCode = 1; socket.close(); };
