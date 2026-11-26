// Military conventions: equipment readiness and NATO message precedence.
import type { SimEvent, VehicleState } from "@shepherd/shared";

/** Equipment readiness: Fully / Partially / Not Mission Capable. */
export type Readiness = "FMC" | "PMC" | "NMC" | "UNKNOWN";

export function readiness(v: VehicleState): Readiness {
  if (!v.contact) return "UNKNOWN";
  if (v.status === "stranded" || v.status === "down" || v.energy < 0.1) return "NMC";
  if (v.faults.includes("motor") || v.faults.includes("radio")) return "NMC";
  if (v.faults.length || v.energy < 0.3 || v.link < 0.4 || v.status === "rtb" || v.status === "lost-link" || v.status === "landed") return "PMC";
  return "FMC";
}

/** NATO message precedence (ACP 121): FLASH (Z), IMMEDIATE (O), PRIORITY (P), ROUTINE (R). */
export type Precedence = "FLASH" | "IMMEDIATE" | "PRIORITY" | "ROUTINE";
export const PRECEDENCE_CODE: Record<Precedence, string> = { FLASH: "Z", IMMEDIATE: "O", PRIORITY: "P", ROUTINE: "R" };

export function precedence(e: SimEvent): Precedence {
  if (e.code === "forced-landing" || e.code === "battery-depleted") return "FLASH";
  if (e.severity === "crit") return "IMMEDIATE";
  if (e.severity === "warn") return "PRIORITY";
  return "ROUTINE";
}
