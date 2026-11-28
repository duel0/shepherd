import type { Anomaly, SimEvent } from "@shepherd/shared";

/** One sound per new episode/escalation, coalesced and rate-limited in wall time. */
export class AlertSoundPolicy {
  private session: string | null = null;
  private seen = new Map<string, Anomaly["severity"]>();
  private lastSound = -Infinity;
  private lastSeverity: Anomaly["severity"] | null = null;
  private eventCursor = 0;
  update(session: string | null, anomalies: Anomaly[], now: number, enabled: boolean, events: SimEvent[] = []): Anomaly["severity"] | null {
    const freshSession = session !== this.session;
    this.session = session;
    if (freshSession) this.eventCursor = 0;
    let candidate: Anomaly["severity"] | null = null;
    for (const a of anomalies) {
      const previous = this.seen.get(a.id);
      if (!freshSession && enabled && a.state === "open" && (previous === undefined || (previous === "warn" && a.severity === "crit"))) {
        if (candidate !== "crit") candidate = a.severity;
      }
    }
    for (const event of events) {
      if (event.id <= this.eventCursor) continue;
      this.eventCursor = event.id;
      if (!freshSession && enabled && event.source !== "simulation" && event.severity !== "info"
        && ["new-task", "decision", "plan"].includes(event.code) && candidate !== "crit") candidate = event.severity;
    }
    this.seen = new Map(anomalies.map((a) => [a.id, a.severity]));
    if (freshSession) { this.lastSound = -Infinity; this.lastSeverity = null; return null; }
    if (!candidate || (now - this.lastSound < 3000 && !(candidate === "crit" && this.lastSeverity === "warn"))) return null;
    this.lastSound = now;
    this.lastSeverity = candidate;
    return candidate;
  }
}
