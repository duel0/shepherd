import { useState } from "react";
import type { VehicleState } from "@shepherd/shared";
import { useStore } from "./store";
import { attention, byException, OPEN_MAX } from "./fleetGroups";
import { ago } from "./time";
import { readiness } from "./military";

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
  // undefined = default (open when small); the operator's choice sticks
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const { flagged, groups } = byException(vehicles, attention);
  const row = (v: VehicleState) => <Row key={v.id} v={v} selected={v.id === selectedId} onClick={() => select(v.id === selectedId ? null : v.id)} />;
  return (
    <aside className="panel fleet">
      <div className="scenario-name mono">{scenario?.name ?? "connecting…"}</div>
      <h2>Fleet <span className="muted">{vehicles.length}</span></h2>
      <section>
        <h3 className={flagged.length ? "attn" : ""}>Needs attention <span className="count">{flagged.length}</span></h3>
        {!flagged.length && <p className="muted fleet-allok">All vehicles in contact, no faults, energy above 30 %.</p>}
        {flagged.map(({ v }) => row(v))}
      </section>
      {groups.map((g) => {
        const moving = g.rest.filter((v) => v.spd > 0.5).length;
        const isOpen = open[g.key] ?? (g.rest.length <= OPEN_MAX || g.rest.some((v) => v.id === selectedId));
        return (
          <section key={g.key}>
            <button className="group-h" onClick={() => setOpen({ ...open, [g.key]: !isOpen })} aria-expanded={isOpen}>
              <span className="chev">{isOpen ? "▾" : "▸"}</span>{g.title}
              <span className="count">{g.rest.length}{g.rest.length !== g.all.length ? ` of ${g.all.length}` : ""}</span>
              <span className="muted grp-sum">{moving} moving</span>
            </button>
            {isOpen && g.rest.map(row)}
          </section>
        );
      })}
    </aside>
  );
}
