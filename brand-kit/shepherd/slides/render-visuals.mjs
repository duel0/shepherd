// Render the standalone visuals (transparent PNG, 2x) for pasting into the slide template.
// Run: node brand-kit/shepherd/slides/render-visuals.mjs
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
const dir = new URL("./pitch/", import.meta.url).pathname; mkdirSync(dir, { recursive: true });
const VISUALS = [["problem-visual.html", "visual-problem.png"], ["product-visual.html", "visual-product.png"], ["planning-visual.html", "visual-planning.png"],
  ["brainstorm-visuals.html", "visual-standout-compare.png", "v1"], ["brainstorm-visuals.html", "visual-standout-numbers.png", "v2"],
  ["brainstorm-visuals.html", "visual-value.png", "v3"], ["brainstorm-visuals.html", "visual-ask.png", "v4"],
  ["brainstorm-visuals.html", "visual-roadmap.png", "v5"], ["brainstorm-visuals.html", "visual-integration.png", "v7"], ["brainstorm-visuals.html", "visual-solution.png", "v8"], ["brainstorm-visuals.html", "visual-integration-b-line.png", "v9"], ["brainstorm-visuals.html", "visual-integration-c-hub.png", "v10"], ["brainstorm-visuals.html", "visual-integration-d-icons.png", "v11"], ["brainstorm-visuals.html", "visual-integration-e-orbit.png", "v12"], ["brainstorm-visuals.html", "visual-integration-f-line.png", "v13"], ["brainstorm-visuals.html", "visual-next-steps.png", "v14"], ["brainstorm-visuals.html", "visual-next-steps-b-timeline.png", "v15"], ["brainstorm-visuals.html", "visual-next-steps-c-stairs.png", "v16"], ["brainstorm-visuals.html", "visual-next-steps-d-chevrons.png", "v17"], ["brainstorm-visuals.html", "visual-next-steps-e-list.png", "v18"],
  ["problem-options.html", "visual-problem-a-tangle.png", "p1"], ["problem-options.html", "visual-problem-b-map.png", "p2"], ["problem-options.html", "visual-problem-b-map-full.png", "p2full"],
  ["problem-options.html", "visual-problem-c-alerts.png", "p3"], ["problem-options.html", "visual-problem-d-scale.png", "p4"]];
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--remote-debugging-port=9346", "--hide-scrollbars", "--allow-file-access-from-files", `--user-data-dir=${mkdtempSync("/tmp/cdp-")}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let t; for (let i = 0; i < 40; i++) { try { t = await (await fetch("http://127.0.0.1:9346/json")).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(t.find((x) => x.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pend = new Map();
const call = (m, p = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } if (m.method === "Runtime.exceptionThrown") console.log("[exception]", m.params.exceptionDetails.exception?.description?.slice(0, 300)); });
await call("Page.enable"); await call("Runtime.enable");
await call("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
await call("Emulation.setDeviceMetricsOverride", { width: 2000, height: 1300, deviceScaleFactor: 2, mobile: false });
for (const [page, out, sel = "v"] of VISUALS) {
  await call("Page.navigate", { url: new URL(`./${page}`, import.meta.url).href }); await sleep(1500);
  for (let i = 0; i < 60; i++) { if ((await call("Runtime.evaluate", { expression: "!window.slideReady || window.slideReady()", returnByValue: true })).result.value) break; await sleep(500); }
  await sleep(800);
  const b = (await call("Runtime.evaluate", { expression: `(() => { const r = document.getElementById(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height]; })()`, returnByValue: true })).result.value;
  const s = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: b[0], y: b[1], width: b[2], height: b[3], scale: 1 } });
  writeFileSync(`${dir}/${out}`, Buffer.from(s.data, "base64")); console.log(out);
}
// the time chart from pitch.html (slide 14) on its own: hide the slide frame, keep the chart
await call("Page.navigate", { url: new URL("./pitch.html", import.meta.url).href }); await sleep(2500);
const tb = (await call("Runtime.evaluate", { expression: `(() => { const s = document.getElementById("p14-time"); s.style.background = "transparent"; for (const e of s.querySelectorAll(".grid,.c,.foot,.credit")) e.style.display = "none"; document.body.style.background = "transparent"; document.documentElement.style.background = "transparent"; s.scrollIntoView(); const r = document.getElementById("tchart").getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height]; })()`, returnByValue: true })).result.value;
{ const s = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: tb[0], y: tb[1], width: tb[2], height: tb[3], scale: 1 } });
  writeFileSync(`${dir}/visual-time.png`, Buffer.from(s.data, "base64")); console.log("visual-time.png"); }
chrome.kill(); process.exit(0);
