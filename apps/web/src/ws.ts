import type { ClientMessage, ServerMessage } from "@shepherd/shared";
import { useStore } from "./store";
import { connectionState } from "./connection";

const BASE = `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname}:8787/ws`;
/** "instructor" consoles also receive ground truth; set once by the injector entry point */
let role: "operator" | "instructor" = "operator";
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;

export function connect(as?: "operator" | "instructor"): void {
  if (as) role = as;
  if (socket && socket.readyState !== WebSocket.CLOSED) return;
  if (retry !== null) { clearTimeout(retry); retry = null; }
  const params = new URLSearchParams();
  if (role === "instructor") params.set("role", role);
  const demo = new URLSearchParams(location.search).get("demo");
  if (demo) params.set("demo", demo);
  const current = new WebSocket(`${BASE}${params.size ? `?${params}` : ""}`);
  socket = current;
  let lastUpdate = performance.now();
  const watchdog = setInterval(() => {
    if (performance.now() - lastUpdate >= 10_000) current.close();
  }, 1_000);
  current.onopen = () => {
    if (socket !== current) return;
    useStore.setState({ connected: true, lastTickAt: null });
  };
  current.onmessage = (e) => {
    if (socket !== current) return;
    try {
      const message = JSON.parse(e.data) as ServerMessage;
      if (!message || typeof message !== "object") return;
      // A valid tick is the heartbeat, including while simulation time is paused.
      if (message.type === "tick") {
        if (!Number.isFinite(message.t) || !Number.isFinite(message.speed) || !Array.isArray(message.vehicles)) return;
      }
      useStore.getState().apply(message);
      if (message.type === "tick" && (message.session === undefined || message.session === useStore.getState().session) && (message.seq === undefined || message.seq === useStore.getState().sequence)) lastUpdate = performance.now();
    } catch {
      // A malformed packet must not break subsequent messages or reconnect handling.
    }
  };
  current.onerror = () => current.close();
  current.onclose = () => {
    clearInterval(watchdog);
    if (socket !== current) return;
    socket = null;
    useStore.getState().setConnected(false);
    retry = setTimeout(connect, 1000);
  };
}

export function send(msg: ClientMessage): boolean {
  const { connected, lastTickAt } = useStore.getState();
  if (socket?.readyState === WebSocket.OPEN && connectionState(connected, lastTickAt, performance.now()) === "live") {
    useStore.setState({ serverError: null });
    socket.send(JSON.stringify({ ...msg, session: useStore.getState().session }));
    return true;
  }
  return false;
}
