export interface VehicleMenuContext { vehicle: string; selectedIds: string[]; session: string | null }
export interface VehicleMenuAnchor { x: number; y: number; width: number; height: number }

export function menuMatchesSelection(context: VehicleMenuContext, ids: string[], session: string | null): boolean {
  return context.session === session && context.selectedIds.length === ids.length
    && context.selectedIds.every((id, index) => ids[index] === id) && ids.includes(context.vehicle);
}

/** Prefer the lower-right of the vehicle; flip at the viewport edge without covering the marker. */
export function placeVehicleMenu(anchor: VehicleMenuAnchor, menu: { width: number; height: number }) {
  const gap = 22, padding = 8;
  const left = anchor.x + gap + menu.width <= anchor.width - padding ? anchor.x + gap : anchor.x - gap - menu.width;
  const top = anchor.y + gap + menu.height <= anchor.height - padding ? anchor.y + gap : anchor.y - gap - menu.height;
  return {
    left: Math.max(padding, Math.min(left, anchor.width - menu.width - padding)),
    top: Math.max(padding, Math.min(top, anchor.height - menu.height - padding)),
  };
}
