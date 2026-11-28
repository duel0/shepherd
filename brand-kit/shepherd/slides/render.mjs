// Render slides.html (next to this file) → the slide PNGs at 3840×2160. Needs Google Chrome (macOS path). Run: node brand-kit/shepherd/slides/render.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
const dir = new URL(".", import.meta.url).pathname;
const src = new URL("./slides.html", import.meta.url).href;
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=9344", "--hide-scrollbars", "--allow-file-access-from-files", `--user-data-dir=${mkdtempSync("/tmp/cdp-")}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let t; for (let i = 0; i < 40; i++) { try { t = await (await fetch("http://127.0.0.1:9344/json")).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(t.find((x) => x.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pend = new Map();
const call = (m, p = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
await call("Page.enable"); await call("Runtime.enable");
await call("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false });
await call("Page.navigate", { url: src }); await sleep(2500);
const files = { title: "title-slide.png", "title-blank": "bg-title-blank.png", content: "bg-content.png", section: "bg-section.png", "title-centered": "title-slide-centered.png" };
for (const [sid, f] of Object.entries(files)) {
  const y = (await call("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(sid)}).getBoundingClientRect().top + scrollY`, returnByValue: true })).result.value;
  const s = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y, width: 1920, height: 1080, scale: 1 } });
  writeFileSync(`${dir}/${f}`, Buffer.from(s.data, "base64")); console.log(f);
}
chrome.kill(); process.exit(0);
