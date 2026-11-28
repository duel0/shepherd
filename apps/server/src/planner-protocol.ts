import type { ClientMessage, GroupResult, LonLat, PlanState, SimEvent, CoordinationState, LoanAssessment } from "@shepherd/shared";
import type { ObservedFrame } from "./sim";
import type { SearchBudget } from "./integration/anytime-assignment";

export type DecisionMessage = Extract<ClientMessage, { type: "decide" | "decide-issue" | "approve-all" | "remove-constraint" | "set-authority" | "group-command" }>
  | { type: "loan-review" | "loan-execute"; vehicle: string; task: string; purpose: "mission" | "relay"; borrower: string; requestId: string; loanId?: string };
export type Intent =
  | { kind: "rtb"; vehicle: string; reason: string; factors?: number[] }
  | { kind: "assign"; vehicle: string; task: string; factors: number[]; continueOnLostLink?: boolean }
  | { kind: "relay"; vehicle: string; at: LonLat; radius: number; label: string }
  | { kind: "recon"; vehicle: string; path: LonLat[]; label: string }
  | { kind: "recovery"; vehicle: string }
  | { kind: "search"; vehicle: string; task: string }
  | { kind: "queue"; vehicle: string; task: string; factors: number[] };
export interface PlannerRequest { id: number; frame: ObservedFrame; triggers: string[]; decision?: DecisionMessage; receipt?: { ok: boolean; detail?: string; groupResult?: GroupResult }; checkpoint?: unknown; searchBudget?: SearchBudget;
  coordination?: CoordinationState; actor?: string;
  /** Internal comparison only; never accepted from WebSocket clients. */
  evaluation?: { strategy: "optimal" | "greedy" | "priority-rule"; objective: "ranked" | "cost-only" };
}
export interface PlannerReply { id: number; plan: PlanState; events: SimEvent[]; intents: Intent[]; checkpoint: unknown; groupResult?: GroupResult;
  loanAssessment?: LoanAssessment }
