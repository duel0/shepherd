import { useEffect, useState } from "react";
import { connectionState } from "./connection";
import { useStore } from "./store";

export function ConnectionStatus() {
  const connected = useStore((s) => s.connected);
  const lastTickAt = useStore((s) => s.lastTickAt);
  const serverError = useStore((s) => s.serverError);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const state = connectionState(connected, lastTickAt, now);
  if (state === "live") return serverError ? <div className="connection-banner" role="alert"><strong>{serverError}</strong><button className="link-btn" onClick={() => useStore.setState({ serverError: null })}>Dismiss</button></div> : null;
  return (
    <div className="connection-banner" role="status" aria-live="polite">
      <strong>{state === "disconnected" ? "No connection to server" : state === "waiting" ? "Waiting for data" : "Updates interrupted"}</strong>
      <span>Data on screen is not live. Controls are locked until updates return.</span>
    </div>
  );
}
