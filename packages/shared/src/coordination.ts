export type DemoPrincipal = "operator-a" | "operator-b" | "supervisor" | "instructor";
export const DEMO_PRINCIPALS: { id: DemoPrincipal; name: string; role: "operator" | "supervisor" | "instructor" }[] = [
  { id: "operator-a", name: "Operator A", role: "operator" }, { id: "operator-b", name: "Operator B", role: "operator" },
  { id: "supervisor", name: "Supervisor", role: "supervisor" }, { id: "instructor", name: "Instructor", role: "instructor" },
];
export interface VehicleControl { vehicle: string; owner: string | null; controller: string; revision: number }
export interface MissionControl { task: string; operator: string; revision: number }
export interface LoanAssessment {
  feasible: boolean; reason: string; etaS?: number; ownEtaS?: number; significant: boolean;
  interruptedTask?: string; interruptedPriority?: number; impact: string; fingerprint: string;
}
export interface FleetLoan {
  id: string; revision: number; vehicle: string; task: string; purpose: "mission" | "relay";
  owner: string; borrower: string; controlRevision: number; missionRevision: number;
  status: "requested" | "approved" | "active" | "rejected" | "cancelled" | "expired" | "stale" | "returned";
  accepted: string[]; reason: string; assessment: LoanAssessment; requestedAt: number; expiresAt: number;
  durationS: number; startedT?: number; untilT?: number; endedT?: number; outcome?: string;
}
export interface CoordinationAudit {
  id: number; at: string; t: number; actor: string; action: string; vehicle?: string; task?: string;
  loan?: string; reason: string; from?: string; to?: string;
}
export interface CoordinationState {
  mode: "multi-demo"; revision: number; operators: (typeof DEMO_PRINCIPALS[number] & { connected: boolean })[];
  controls: VehicleControl[]; missions: MissionControl[]; loans: FleetLoan[]; audit: CoordinationAudit[];
}
export interface LoanSuggestion { vehicle: string; task: string; borrower: string; purpose: "mission" | "relay"; assessment: LoanAssessment }
export type CoordinationMessage =
  | { type: "assign-control"; requestId: string; vehicle: string; operator: string | null; revision: number; reason: string }
  | { type: "assign-mission"; requestId: string; task: string; operator: string; revision: number; reason: string }
  | { type: "request-loan"; requestId: string; vehicle: string; task: string; purpose: "mission" | "relay"; durationS: number; reason: string; revision: number }
  | { type: "decide-loan"; requestId: string; loan: string; revision: number; action: "accept" | "reject" | "cancel" | "return"; reason: string };
