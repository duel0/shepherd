// NATO APP-6 / MIL-STD-2525C symbols rendered by milsymbol, cached as data URLs for deck.gl.
import ms from "milsymbol";
import type { Site, VehicleState, VehicleType } from "@shepherd/shared";

const SIDC: Record<VehicleType, string> = {
  "ugv.tracked": "SFGPEVU----", // friendly ground equipment, utility vehicle
  "uav.vtol": "SFAPMFQ----", // friendly air, military UAV
  "uav.multirotor": "SFAPMFQR---", // friendly air, UAV (relay role)
  "usv.surface": "SFSPCU----", // friendly sea surface, unmanned surface vessel (2525C — verify code)
};
const SITE_SIDC: Record<Site["kind"], string> = {
  forward_support_point: "SFGPUSS----F", // supply unit, battalion
  company_position: "SFGPUCA----E", // armour, company
  platoon_position: "SFGPUCA----D", // armour, platoon
};

export interface Icon { url: string; width: number; height: number; anchorX: number; anchorY: number; id: string }
const cache = new Map<string, Icon>();

function render(key: string, sidc: string, opts: Record<string, unknown>): Icon {
  const hit = cache.get(key);
  if (hit) return hit;
  const sym = new ms.Symbol(sidc, {
    size: 22,
    infoColor: "#EBF3F7",
    infoSize: 46,
    outlineWidth: 3,
    outlineColor: "#0D1215",
    ...opts,
  });
  const canvas = sym.asCanvas(2);
  const a = sym.getAnchor();
  const icon = {
    id: key, url: canvas.toDataURL(), width: canvas.width, height: canvas.height,
    anchorX: a.x * 2, anchorY: a.y * 2,
  };
  cache.set(key, icon);
  return icon;
}

export function vehicleIcon(v: VehicleState, selected: boolean): Icon {
  const critical = v.energy < 0.2 || v.link < 0.2;
  const key = `${v.id}|${selected}|${critical}`;
  return render(key, SIDC[v.type], {
    uniqueDesignation: v.id,
    ...(critical ? { fillColor: "#C12D30" } : {}),
    ...(selected ? { outlineColor: "#DFB844", outlineWidth: 6 } : {}),
  });
}

export function siteIcon(s: Site): Icon {
  return render(`site|${s.id}`, SITE_SIDC[s.kind], { uniqueDesignation: s.id });
}
