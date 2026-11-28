// Render pitch.html (next to this file) → pitch/NN-name.png at 3840×2160, one per slide. Needs Google Chrome (macOS path).
// Run: node brand-kit/shepherd/slides/render-pitch.mjs
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
const dir = new URL("./pitch/", import.meta.url).pathname; mkdirSync(dir, { recursive: true });
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=9345", "--hide-scrollbars", "--allow-file-access-from-files", `--user-data-dir=${mkdtempSync("/tmp/cdp-")}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let t; for (let i = 0; i < 40; i++) { try { t = await (await fetch("http://127.0.0.1:9345/json")).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(t.find((x) => x.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pend = new Map();
const call = (m, p = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } if (m.method === "Runtime.exceptionThrown") console.log("[exception]", m.params.exceptionDetails.exception?.description?.slice(0, 300)); });
await call("Page.enable"); await call("Runtime.enable");
await call("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false });
await call("Page.navigate", { url: new URL("./pitch.html", import.meta.url).href }); await sleep(3000);
const ids = (await call("Runtime.evaluate", { expression: "[...document.querySelectorAll('.s')].map((s) => s.id)", returnByValue: true })).result.value;
for (const sid of ids) {
  const y = (await call("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(sid)}).getBoundingClientRect().top + scrollY`, returnByValue: true })).result.value;
  const s = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y, width: 1920, height: 1080, scale: 1 } });
  const name = sid.replace(/^p(\d+[a-z]?)-/, "$1-");
  writeFileSync(`${dir}/${name}.png`, Buffer.from(s.data, "base64")); console.log(name);
}
chrome.kill(); process.exit(0);
