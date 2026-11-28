import { useState, type MouseEvent } from "react";
import type { VehicleState } from "@shepherd/shared";
import { useStore } from "./store";
import { attention, byException, OPEN_MAX } from "./fleetGroups";
import { recovered } from "./recovery";
import { ago } from "./time";
import { readiness } from "./military";
import { ControlBadge } from "./CoordinationPanel";
import { mine } from "./coordination";

function level(x: number, warn: number, crit: number) {
  return x < crit ? "crit" : x < warn ? "warn" : "ok";
}

function Row({ v, selected, onClick }: { v: VehicleState; selected: boolean; onClick: (event: MouseEvent<HTMLButtonElement>) => void }) {
  const e = level(v.energy, 0.3, 0.2);
  const l = level(v.link, 0.4, 0.2);
  const t = useStore((s) => s.t);
  const back = recovered(`fleet:${v.id}`, attention(v) ? (attention(v)!.rank <= 3 ? "crit" : "warn") : "ok");
  if (!v.contact) {
    return (
      <button className={`row offline ${selected ? "selected" : ""}`} onClick={onClick}>
        <ControlBadge vehicle={v.id} />
        <div className="row-top">
          <span className="callsign">{v.id} <span className="rdy UNKNOWN">UNKNOWN</span></span>
          <span className="mono tag crit">NO CONTACT</span>
        </div>
        <div className="row-order muted">{v.status === "stranded" ? "battery depleted" : v.status === "down" ? "forced landing" : "link lost"} · LKP {ago(t - v.lastContact)} ago</div>
      </button>
    );
  }
  return (
    <button className={`row ${selected ? "selected" : ""} ${back ? "recovered" : ""}`} onClick={onClick}>
      <ControlBadge vehicle={v.id} />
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
  const rawVehicles = useStore((s) => s.vehicles);
  const coordination = useStore((s) => s.plan?.coordination), actor = useStore((s) => s.identity.principal), onlyMine = useStore((s) => s.onlyMine);
  const vehicles = onlyMine ? rawVehicles.filter((v) => mine(coordination, actor, v.id)) : rawVehicles;
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const select = useStore((s) => s.select);
  const scenario = useStore((s) => s.scenario);
  // undefined = default (open when small); the operator's choice sticks
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const { flagged, groups } = byException(vehicles, attention);
  const row = (v: VehicleState) => <Row key={v.id} v={v} selected={selectedIds.includes(v.id)} onClick={(e) => select(v.id, e.ctrlKey || e.metaKey || e.shiftKey)} />;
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

/** The fleet list stays out of the way so the map gets the whole width: a slim tab on the left edge (with the
 *  number of vehicles that need attention) slides the list over the map on hover; a click pins it open. */
export function FleetDock() {
  const vehicles = useStore((s) => s.vehicles);
  const [pinned, setPinned] = useState(false);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const { flagged } = byException(vehicles, attention);
  const n = flagged.length;
  return (
    <div className={`fleet-dock ${pinned ? "pinned" : ""}`}>
      <FleetPanel />
      <button className="fleet-tab" onClick={() => setPinned(!pinned)} title={pinned ? "Unpin the fleet list" : "Pin the fleet list open"}>
        <span className="ft-label">FLEET</span>
        <span className="ft-count mono">{vehicles.length}</span>
        {n > 0 && <span className="ft-attn mono" title={`${n} need attention`}>{n}</span>}
        <span className="ft-pin">{pinned ? "◂" : "▸"}</span>
      </button>
      {!pinned && flagged.length > 0 && (
        <div className="fleet-alerts">
          {flagged.slice(0, 8).map(({ v, a }) => (
            <button key={v.id} className={`fa-card ${a.rank <= 3 ? "crit" : "warn"} ${v.id === selectedId ? "on" : ""}`} onClick={() => select(v.id === selectedId ? null : v.id)}>
              <b className="mono">{v.id}</b><span>{a.why}{v.contact ? ` · ${Math.round(v.energy * 100)} %` : ""}</span>
            </button>
          ))}
          {flagged.length > 8 && <span className="fa-more mono">+{flagged.length - 8} more</span>}
        </div>
      )}
    </div>
  );
}
