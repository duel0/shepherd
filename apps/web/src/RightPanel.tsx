// Right column: PLAN (decisions, tasks) and VEHICLE (telemetry) tabs.
import { useStore } from "./store";
import { PlanPanel } from "./PlanPanel";
import { TelemetryPanel } from "./TelemetryPanel";
import { InjectPanel } from "./InjectPanel";
import { MissionsPanel, MonitoringPanel } from "./MonitoringPanel";

export function RightPanel() {
  const tab = useStore((s) => s.tab);
  const setTab = useStore((s) => s.setTab);
  const selectedId = useStore((s) => s.selectedId);
  const pending = useStore((s) => s.plan?.proposals.reduce((n, p) => n + p.changes.filter((c) => c.status === "pending").length, 0) ?? 0);
  return (
    <div className="right">
      <nav className="tabs mono">
        <button className={tab === "monitor" ? "on" : ""} onClick={() => setTab("monitor")}>MONITOR</button>
        <button className={tab === "plan" ? "on" : ""} onClick={() => setTab("plan")}>
          PLAN {pending > 0 && <span className="badge">{pending}</span>}
        </button>
        <button className={tab === "vehicle" ? "on" : ""} onClick={() => setTab("vehicle")}>
          VEHICLE {selectedId && <span className="muted">· {selectedId}</span>}
        </button>
        <button className={tab === "missions" ? "on" : ""} onClick={() => setTab("missions")}>TASKS</button>
        <button className={`inject-tab ${tab === "inject" ? "on" : ""}`} onClick={() => setTab("inject")} title="Instructor: inject faults">⚡ INJECT</button>
      </nav>
      {tab === "monitor" ? <MonitoringPanel /> : tab === "missions" ? <MissionsPanel /> : tab === "plan" ? <PlanPanel /> : tab === "inject" ? <InjectPanel /> : selectedId ? <TelemetryPanel /> : <aside className="panel telemetry"><div className="muted">Select a vehicle on the map or in the fleet list.</div></aside>}
    </div>
  );
}
