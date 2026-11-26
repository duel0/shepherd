import type { Anomaly, VehicleState } from "@shepherd/shared";

/** Independent of proposals: declining a suggestion cannot resolve an anomaly. */
export class Monitor {
  private active = new Map<string, Anomaly>();
  private records: Anomaly[] = [];
  private sequence = 0;
  update(vehicles: VehicleState[], t: number) {
    const present = new Set<string>();
    const observe = (key: string, vehicle: string, kind: Anomaly["kind"], text: string, severity: Anomaly["severity"]) => {
      present.add(key);
      let item = this.active.get(key);
      if (!item) {
        item = { id: `A${++this.sequence}`, vehicle, kind, text, severity, state: "open", openedT: t, updatedT: t };
        this.active.set(key, item); this.records.push(item);
      } else if (item.text !== text || item.severity !== severity) {
        if (severity === "crit" && item.severity !== "crit") { item.state = "open"; item.acknowledgedT = undefined; }
        Object.assign(item, { text, severity, updatedT: t });
      }
    };
    for (const v of vehicles) {
      if (!v.contact) observe(`telemetry:${v.id}`, v.id, "telemetry", "No contact: current state is unverified", "crit");
      if (v.energy <= 0.2) observe(`energy:${v.id}`, v.id, "energy", v.energy <= 0.1 ? "Last reported battery critical" : "Last reported battery low", v.energy <= 0.1 ? "crit" : "warn");
      for (const fault of v.faults) observe(`fault:${v.id}:${fault}`, v.id, "fault", `Reported ${fault} fault`, fault === "motor" || fault === "radio" ? "crit" : "warn");
    }
    for (const [key, item] of this.active) if (!present.has(key)) {
      // Missing telemetry cannot prove a previously reported health problem is resolved.
      if (item.kind !== "telemetry" && !vehicles.find((v) => v.id === item.vehicle)?.contact) continue;
      Object.assign(item, { state: "resolved", resolvedT: t, updatedT: t });
      this.active.delete(key);
    }
    this.records = this.records.filter((a) => a.state !== "resolved").concat(this.records.filter((a) => a.state === "resolved").slice(-100));
  }
  acknowledge(id: string, t: number) {
    const item = this.records.find((a) => a.id === id && a.state === "open");
    if (item) Object.assign(item, { state: "acknowledged", acknowledgedT: t, updatedT: t });
  }
  manage(vehicle: string, t: number) {
    for (const item of this.active.values()) if (item.vehicle === vehicle) Object.assign(item, { state: "in-progress", updatedT: t });
  }
  state(): Anomaly[] { return structuredClone(this.records); }
}
