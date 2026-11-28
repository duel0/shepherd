import type { CoordinationState } from "@shepherd/shared";
export const mine = (state: CoordinationState | undefined, actor: string | null, vehicle: string) => !state || state.controls.some((c) => c.vehicle === vehicle && (c.owner === actor || c.controller === actor));
export const controllable = (state: CoordinationState | undefined, actor: string | null, vehicle: string) => !state || state.controls.some((c) => c.vehicle === vehicle && c.controller === actor);
