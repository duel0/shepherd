import type { ScenarioDraft, ProposedEvent } from "@shepherd/shared";

export function editDraft(draft: ScenarioDraft, changes: Partial<Omit<ScenarioDraft, "id" | "baseId" | "baseHash" | "revision">>): ScenarioDraft {
  return { ...draft, ...changes, revision: draft.revision + 1 };
}
export function proposalIsCurrent(current: ScenarioDraft | null, requested: ScenarioDraft, session: string | null, requestedSession: string): boolean {
  return session === requestedSession && current !== null && JSON.stringify(current) === JSON.stringify(requested);
}
export function acceptProposal(current: ScenarioDraft, requested: ScenarioDraft, events: ProposedEvent[], session: string | null, requestedSession: string): ScenarioDraft {
  if (!proposalIsCurrent(current, requested, session, requestedSession)) throw new Error("Draft changed. Generate a new proposal.");
  return editDraft(current, { events: structuredClone(events) });
}
