import type { Intent } from "./planner-protocol";
import { Simulation } from "./sim";
import { carries, cannotCarry, energyForMetres, haversineM, isAir } from "@shepherd/shared";

/** Preflight the complete batch before mutating the authoritative game world. */
export function executeBatch(sim: Simulation, intents: Intent[]): { ok: boolean; detail?: string } {
  const used = new Set<string>();
  const deliveries = new Set<string>();
  for (const intent of intents) {
    const v = sim.vehicle(intent.vehicle);
    if (!v || v.destroyed) return { ok: false, detail: `${intent.vehicle}: unavailable` };
    if (used.has(intent.vehicle)) return { ok: false, detail: "Conflicting commands for one vehicle" };
    used.add(intent.vehicle);
    if (intent.kind === "recovery") {
      if (v.recoveryAt !== undefined) return { ok: false, detail: "Recovery already requested" };
      continue;
    }
    if (!v.report.contact || v.depleted || v.recoveryAt !== undefined || v.report.faults.includes("motor")) return { ok: false, detail: `${intent.vehicle}: state changed before dispatch` };
    if (intent.kind === "rtb" && !isAir(v.spec.type)) {
      const route = sim.roads.route(v.report.pos, sim.home(v), intent.factors ? (e) => intent.factors![e] : undefined);
      if (!route || v.report.energy < energyForMetres(v.profile, route.lengthM, v.report.payload?.kg ?? 0)) return { ok: false, detail: "Return route no longer feasible" };
    }
    if (intent.kind === "relay") {
      const transitMinutes = haversineM(v.report.pos, intent.at) / 1000 / v.profile.cruiseKmh * 60;
      if (!v.spec.capabilities.includes("relay") || v.report.faults.includes("radio") || v.report.energy - transitMinutes * v.profile.energyPerMin - sim.bingo(v.report, intent.at) < 20 * v.profile.energyPerMin) return { ok: false, detail: "Relay state changed before dispatch" };
    }
    if (intent.kind === "recon" && (!v.spec.capabilities.includes("recon.eo_ir") || v.report.faults.includes("sensor"))) return { ok: false, detail: "Sensor unavailable before dispatch" };
    if (intent.kind === "search") {
      const task = sim.tasks.get(intent.task);
      if (!task || task.type !== "search" || task.status === "done" || v.report.faults.includes("sensor")) return { ok: false, detail: "Search no longer possible" };
    }
    if (intent.kind === "queue") {
      const task = sim.tasks.get(intent.task);
      if (!task || task.status === "done" || task.status === "failed" || sim.queuedTask(intent.vehicle)) return { ok: false, detail: "Next job no longer possible" };
    }
    if (intent.kind === "assign") {
      const task = sim.tasks.get(intent.task);
      if (!task || task.status === "done" || task.status === "failed" || deliveries.has(task.id)) return { ok: false, detail: "Task no longer available" };
      deliveries.add(task.id);
      if (intent.factors.length !== sim.roads.g.edges.length || intent.factors.some((f) => Number.isNaN(f) || f < 1)) return { ok: false, detail: "Invalid route costs" };
      if (!v.spec.capabilities.includes("cargo") || cannotCarry(v.profile, task.cargo)) return { ok: false, detail: "Cargo or capacity incompatible" };
      const loaded = carries(v.report.payload, task.cargo);
      const origin = sim.origin(task);
      const direct = loaded || haversineM(v.report.pos, origin) < 400;
      const a = direct ? null : sim.roads.route(v.report.pos, origin, (e) => intent.factors[e]);
      const b = sim.roads.route(direct ? v.report.pos : origin, sim.site(task.to!), (e) => intent.factors[e]);
      const back = sim.roads.route(sim.site(task.to!), sim.home(v), (e) => intent.factors[e]);
      const curKg = v.report.payload?.kg ?? 0, taskKg = task.cargo?.kg ?? 0;
      const need = loaded
        ? energyForMetres(v.profile, b?.lengthM ?? 0, curKg)
        : energyForMetres(v.profile, a?.lengthM ?? 0, curKg) + energyForMetres(v.profile, b?.lengthM ?? 0, taskKg);
      if ((!direct && !a) || !b || !back || v.report.energy - need - energyForMetres(v.profile, back.lengthM, 0) < 0.03) return { ok: false, detail: "Route or energy changed before dispatch" };
    }
  }
  for (const intent of intents) {
    switch (intent.kind) {
      case "rtb": sim.cmdRtb(intent.vehicle, intent.reason, intent.factors ? (e) => intent.factors![e] : undefined); break;
      case "assign": sim.cmdDeliver(intent.vehicle, intent.task, (e) => intent.factors[e], intent.continueOnLostLink === true); break;
      case "relay": sim.cmdRelay(intent.vehicle, intent.at, intent.radius, intent.label); break;
      case "recon": sim.cmdRecon(intent.vehicle, intent.path, intent.label); break;
      case "recovery": sim.cmdRecovery(intent.vehicle); break;
      case "search": sim.cmdSearch(intent.vehicle, intent.task); break;
      case "queue": sim.cmdQueueDeliver(intent.vehicle, intent.task, (e) => intent.factors[e]); break;
    }
  }
  return { ok: true };
}
