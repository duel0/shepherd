// NATO APP-6 / MIL-STD-2525C symbols (milsymbol), restyled in the EDTH palette:
// yellow fill with dark grey frame and icon (selected: grey fill, yellow frame and icon),
// no glow, monospace callsign tag.
// Rendered once per (vehicle, state) and cached as data URLs for deck.gl.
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

const C = {
  bg: "#0D1215", fill: "#16190f", accent: "#DFB844", accentHot: "#F3CC5A",
  crit: "#C12D30", critFill: "#2a0d0e", text: "#EBF3F7", site: "#C9D2D6",
  grey: "#242A2D", line: "#50565A", neutral: "#AEB8BD", warn: "#F09D24", friend: "#80D4F5",
};

type Theme = { fill: string; frame: string; icon: string; glow: string; tag: string };
// Colour only where attention is needed: neutral normally, yellow for a warning, red when critical.
const THEMES: Record<"normal" | "selected" | "warning" | "critical" | "site" | "offline" | "offlineSelected", Theme> = {
  offline: { fill: "#8a9296", frame: "#C9D2D6", icon: C.grey, glow: "", tag: "#8a9296" },
  offlineSelected: { fill: "#8a9296", frame: C.text, icon: C.grey, glow: "", tag: C.text },
  // APP-6 friendly fill (light blue) when all is well: high contrast on the dark map and read as "own forces";
  // yellow = warning, red = critical; the selected vehicle gets a white frame
  normal: { fill: C.friend, frame: C.bg, icon: C.bg, glow: "", tag: C.line },
  warning: { fill: C.warn, frame: C.bg, icon: C.bg, glow: "", tag: C.warn },
  selected: { fill: C.friend, frame: C.text, icon: C.bg, glow: "", tag: C.text },
  critical: { fill: C.crit, frame: C.bg, icon: C.text, glow: "", tag: C.crit },
  site: { fill: C.grey, frame: C.site, icon: C.site, glow: "", tag: C.line },
};

const all = (c: string) => ms.ColorMode(c, c, c, c, c);

export interface Icon { url: string; width: number; height: number; anchorX: number; anchorY: number; id: string }
const cache = new Map<string, Icon>();
const SCALE = 2; // render at 2× for crisp icons on HiDPI screens
const GLOW = 10;

function render(key: string, sidc: string, theme: Theme, opts: Record<string, unknown>): Icon {
  const hit = cache.get(key);
  if (hit) return hit;
  const sym = new ms.Symbol(sidc, {
    size: 22,
    colorMode: all(theme.fill), // fill colour for every affiliation
    frameColor: all(theme.frame),
    iconColor: all(theme.icon),
    infoColor: C.text,
    infoSize: 38,
    fontfamily: "IBM Plex Mono, ui-monospace, monospace",
    infoBackground: "#0D1215D9",
    infoBackgroundFrame: theme.tag,
    outlineWidth: 2,
    outlineColor: C.bg,
    strokeWidth: 3.2,
    ...opts,
  });
  const src = sym.asCanvas(SCALE);
  const a = sym.getAnchor();

  // Composite onto a padded canvas with a coloured glow.
  const pad = GLOW * SCALE;
  const out = document.createElement("canvas");
  out.width = src.width + pad * 2;
  out.height = src.height + pad * 2;
  const ctx = out.getContext("2d")!;
  if (theme.glow) {
    ctx.shadowColor = theme.glow;
    ctx.shadowBlur = GLOW * SCALE;
    ctx.drawImage(src, pad, pad);
    ctx.shadowBlur = 0;
  }
  ctx.drawImage(src, pad, pad);

  const icon = {
    id: key, url: out.toDataURL(), width: out.width, height: out.height,
    anchorX: a.x * SCALE + pad, anchorY: a.y * SCALE + pad,
  };
  cache.set(key, icon);
  return icon;
}

/** `lkp`: label suffix for vehicles out of contact, e.g. "LKP 01:31Z". */
export function vehicleIcon(v: VehicleState, selected: boolean, lkp?: string): Icon {
  if (!v.contact) {
    const state = selected ? "offlineSelected" : "offline";
    // LKP time is drawn by a separate text layer: wider icons broke deck's runtime icon atlas.
    void lkp;
    return render(`${v.id}|${state}`, SIDC[v.type], THEMES[state], { uniqueDesignation: v.id });
  }
  const critical = v.energy < 0.2 || v.link < 0.2 || v.status === "lost" || v.status === "stranded" || v.status === "down";
  const warning = v.energy < 0.3 || v.link < 0.4 || v.faults.length > 0 || v.status === "lost-link";
  const state = selected ? "selected" : critical ? "critical" : warning ? "warning" : "normal";
  return render(`${v.id}|${state}`, SIDC[v.type], THEMES[state], { uniqueDesignation: v.id });
}

export function siteIcon(s: Site): Icon {
  return render(`site|${s.id}`, SITE_SIDC[s.kind], THEMES.site, { uniqueDesignation: s.id, size: 20 });
}

/** Icon height in CSS pixels (deck sizes icons by height). */
export const iconPx = (i: Icon) => i.height / SCALE;

/** Symbols are drawn to canvas once; redraw them after the web font has loaded. */
export const symbolFontReady: Promise<void> = (document.fonts?.load("600 12px 'IBM Plex Mono'") ?? Promise.resolve([]))
  .then(() => { cache.clear(); })
  .catch(() => undefined);
