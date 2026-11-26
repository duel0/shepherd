import type { VehicleState } from "@shepherd/shared";
import { useStore } from "./store";
import { ago } from "./time";
import { readiness } from "./military";

const GROUPS: { title: string; match: (v: VehicleState) => boolean }[] = [
  { title: "UGV · resupply", match: (v) => v.type === "ugv.tracked" },
  { title: "UAV · reconnaissance", match: (v) => v.type === "uav.vtol" },
  { title: "Relay", match: (v) => v.type === "uav.multirotor" },
  { title: "USV · surface", match: (v) => v.type === "usv.surface" },
];

function level(x: number, warn: number, crit: number) {
  return x < crit ? "crit" : x < warn ? "warn" : "ok";
}

function Row({ v, selected, onClick }: { v: VehicleState; selected: boolean; onClick: () => void }) {
  const e = level(v.energy, 0.3, 0.2);
  const l = level(v.link, 0.4, 0.2);
  const t = useStore((s) => s.t);
  if (!v.contact) {
    return (
      <button className={`row offline ${selected ? "selected" : ""}`} onClick={onClick}>
        <div className="row-top">
          <span className="callsign">{v.id} <span className="rdy UNKNOWN">UNKNOWN</span></span>
          <span className="mono tag crit">NO CONTACT</span>
        </div>
        <div className="row-order muted">{v.status === "stranded" ? "battery depleted" : v.status === "down" ? "forced landing" : "signal lost"} · LKP {ago(t - v.lastContact)} ago</div>
      </button>
    );
  }
  return (
    <button className={`row ${selected ? "selected" : ""}`} onClick={onClick}>
      <div className="row-top">
        <span className="callsign">{v.id} <span className={`rdy ${readiness(v)}`}>{readiness(v)}</span></span>
        <span className="mono muted">{v.spd.toFixed(0)} km/h</span>
      </div>
      <div className="row-order muted">{v.order}</div>
      <div className="row-bars">
        <div className="bar" title={`Energy ${(v.energy * 100).toFixed(0)}%`}>
          <div className={`fill ${e}`} style={{ width: `${v.energy * 100}%` }} />
        </div>
        <span className={`mono tag ${e}`}>{(v.energy * 100).toFixed(0)}%</span>
        <span className={`mono tag ${l}`} title="Link quality to FSP">
          ◉ {(v.link * 100).toFixed(0)}
        </span>
      </div>
    </button>
  );
}

export function FleetPanel() {
  const vehicles = useStore((s) => s.vehicles);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const scenario = useStore((s) => s.scenario);
  return (
    <aside className="panel fleet">
      <div className="scenario-name mono">{scenario?.name ?? "connecting…"}</div>
      <div className="mono muted">SIMULATION · SYNTHETIC DATA</div>
      <h2>Fleet <span className="muted">{vehicles.length}</span></h2>
      {GROUPS.map((g) => (
        <section key={g.title}>
          <h3>{g.title}</h3>
          {vehicles.filter(g.match).map((v) => (
            <Row key={v.id} v={v} selected={v.id === selectedId} onClick={() => select(v.id === selectedId ? null : v.id)} />
          ))}
        </section>
      ))}
    </aside>
  );
}
