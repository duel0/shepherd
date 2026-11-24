// APP-6 style tactical graphics and the MGRS grid, as deck.gl layers.
//   grid: 10 km lines always, 1 km lines when zoomed in; labelled with 2-digit grid numbers
//   range rings from the FSP; LT/BY border; FLOT (friendly, blue, with bumps);
//   named supply routes (MSR/ASR); phase lines; checkpoints.
import { PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { PathStyleExtension, type PathStyleExtensionProps } from "@deck.gl/extensions";
import { CORRIDOR_BBOX, destination, fromUtm, haversineM, toUtm, type LonLat, type TacticalGraphics } from "@shepherd/shared";

type Path = { id: string; path: LonLat[] };
type Label = { text: string; pos: LonLat };
const ZONE = 35;
const WHITE: [number, number, number] = [235, 243, 247];
const FRIEND: [number, number, number] = [96, 176, 255];
const dash = new PathStyleExtension({ dash: true });
const FONT = "IBM Plex Mono, monospace";

/** MGRS/UTM grid lines over the corridor at a given spacing (m). */
function gridLines(step: number): { lines: Path[]; labels: Label[] } {
  const [w, s, e, n] = CORRIDOR_BBOX;
  const corners = [toUtm(w, s, ZONE), toUtm(e, s, ZONE), toUtm(w, n, ZONE), toUtm(e, n, ZONE)];
  const minE = Math.floor(Math.min(...corners.map((c) => c[0])) / step) * step;
  const maxE = Math.ceil(Math.max(...corners.map((c) => c[0])) / step) * step;
  const minN = Math.floor(Math.min(...corners.map((c) => c[1])) / step) * step;
  const maxN = Math.ceil(Math.max(...corners.map((c) => c[1])) / step) * step;
  const lines: Path[] = [], labels: Label[] = [];
  const two = (v: number) => String(Math.floor((v % 100000) / 1000)).padStart(2, "0");
  for (let E = minE; E <= maxE; E += step) {
    const path: LonLat[] = [];
    for (let N = minN; N <= maxN; N += 2000) path.push(fromUtm(E, N, ZONE));
    lines.push({ id: `E${E}`, path });
    labels.push({ text: two(E), pos: fromUtm(E + step * 0.04, maxN - step * 0.6, ZONE) });
  }
  for (let N = minN; N <= maxN; N += step) {
    const path: LonLat[] = [];
    for (let E = minE; E <= maxE; E += 2000) path.push(fromUtm(E, N, ZONE));
    lines.push({ id: `N${N}`, path });
    labels.push({ text: two(N), pos: fromUtm(minE + step * 0.6, N + step * 0.04, ZONE) });
  }
  return { lines, labels };
}
const GRID10 = gridLines(10_000);
const GRID1 = gridLines(1_000);

function circle(center: LonLat, radiusM: number, n = 128): LonLat[] {
  return Array.from({ length: n + 1 }, (_, i) => destination(center, (i / n) * 360, radiusM));
}

/** Points every `stepM` metres along a polyline. */
function along(path: LonLat[], stepM: number): LonLat[] {
  const out: LonLat[] = [];
  let next = 0, acc = 0;
  for (let i = 1; i < path.length; i++) {
    const d = haversineM(path[i - 1], path[i]);
    while (acc + d >= next) {
      const t = (next - acc) / (d || 1);
      out.push([path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t]);
      next += stepM;
    }
    acc += d;
  }
  return out;
}
/** Semicircle arcs (radius r m) every `step` m along the FLOT, bulging toward the border. */
function flotBumps(flot: LonLat[], border: LonLat[], step = 3200, r = 420): LonLat[][] {
  const pts = along(flot, step);
  const nearestBorder = (p: LonLat) => border.reduce((b, q) => (haversineM(p, q) < haversineM(p, b) ? q : b), border[0]);
  return pts.slice(1).map((c, i) => {
    const prev = pts[i];
    const dir = bearingFromTo(prev, c);
    const toBorder = border.length ? bearingFromTo(c, nearestBorder(c)) : dir + 90;
    // pick the side (±90° from the line direction) that faces the border
    const side = Math.cos(((toBorder - (dir + 90)) * Math.PI) / 180) >= 0 ? dir + 90 : dir - 90;
    return Array.from({ length: 13 }, (_, k) => destination(c, side - 90 + (k * 180) / 12, r));
  });
}
const bearingFromTo = (a: LonLat, b: LonLat) => (Math.atan2(
  Math.sin(((b[0] - a[0]) * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180),
  Math.cos((a[1] * Math.PI) / 180) * Math.sin((b[1] * Math.PI) / 180) - Math.sin((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.cos(((b[0] - a[0]) * Math.PI) / 180),
) * 180) / Math.PI;

const midpoint = (path: LonLat[]): LonLat => along(path, Math.max(1, totalM(path) / 2))[1] ?? path[Math.floor(path.length / 2)];
const totalM = (path: LonLat[]) => path.reduce((s, p, i) => (i ? s + haversineM(path[i - 1], p) : 0), 0);

const label = (id: string, data: Label[], color: [number, number, number, number], size = 11, bg = true) =>
  new TextLayer<Label>({
    id, data, getPosition: (d) => d.pos, getText: (d) => d.text, getSize: size, getColor: color,
    fontFamily: FONT, fontWeight: 600, background: bg, getBackgroundColor: [13, 18, 21, 210], backgroundPadding: [4, 2],
    characterSet: "auto",
  });

export interface TacticalToggles { frontier: boolean; routes: boolean; control: boolean; grid: boolean; rings: boolean }

export function tacticalLayers(g: TacticalGraphics | null, fsp: LonLat | undefined, zoom: number, visible: boolean, on: TacticalToggles) {
  if (!g || !visible) return [];
  const rings = fsp ? [10_000, 20_000, 30_000].map((r) => ({ id: `R${r}`, path: circle(fsp, r), r })) : [];
  // APP-6 FLOT: semicircles on the enemy side of the line (away from the friendly interior).
  const bumps = flotBumps(g.flot, g.border);
  return [
    // MGRS grid
    ...(!on.grid ? [] : [
    new PathLayer<Path>({ id: "grid10", data: GRID10.lines, getPath: (d) => d.path, getColor: [...WHITE, 34], getWidth: 1, widthUnits: "pixels" }),
    new PathLayer<Path>({ id: "grid1", data: GRID1.lines, getPath: (d) => d.path, getColor: [...WHITE, 16], getWidth: 1, widthUnits: "pixels", visible: zoom >= 11.5 }),
    label("grid10-labels", GRID10.labels, [...WHITE, 120], 10, false),
    ...(zoom >= 11.5 ? [label("grid1-labels", GRID1.labels, [...WHITE, 90], 9, false)] : []),
    ]),
    // range rings from the FSP
    ...(!on.rings ? [] : [
    new PathLayer<{ id: string; path: LonLat[] }, PathStyleExtensionProps<{ id: string; path: LonLat[] }>>({
      id: "range-rings", data: rings, getPath: (d) => d.path, getColor: [...WHITE, 50], getWidth: 1, widthUnits: "pixels",
      getDashArray: [6, 6], extensions: [dash],
    }),
    label("range-labels", rings.map((r) => ({ text: `${r.id.slice(1, -3)} KM`, pos: destination(fsp!, 90, Number(r.id.slice(1))) })), [...WHITE, 130], 9),
    ]),
    // international boundary
    ...(!on.frontier ? [] : [
    new PathLayer<Path, PathStyleExtensionProps<Path>>({
      id: "border", data: [{ id: "LT-BY", path: g.border }], getPath: (d) => d.path, getColor: [193, 45, 48, 130], getWidth: 1.5, widthUnits: "pixels",
      getDashArray: [10, 5], extensions: [dash],
    }),
    label("border-labels", along(g.border, 40_000).slice(1).map((p) => ({ text: "LT | BY", pos: p })), [240, 140, 140, 200], 9),
    // FLOT: friendly forward line with bumps toward the enemy
    new PathLayer<Path>({ id: "flot", data: [{ id: "FLOT", path: g.flot }], getPath: (d) => d.path, getColor: [...FRIEND, 170], getWidth: 1.75, widthUnits: "pixels" }),
    new PathLayer<LonLat[]>({
      id: "flot-bumps", data: bumps, getPath: (d) => d, getColor: [...FRIEND, 170], getWidth: 1.5, widthUnits: "pixels",
    }),
    label("flot-labels", along(g.flot, 30_000).slice(1).map((p) => ({ text: "FLOT", pos: p })), [...FRIEND, 230], 9),
    ]),
    // supply routes
    ...(!on.routes ? [] : [
    new PathLayer<{ name: string; kind: string; path: LonLat[] }>({
      id: "supply-routes", data: g.routes, getPath: (d) => d.path, getColor: (d) => [...WHITE, d.kind === "MSR" ? 40 : 26],
      getWidth: (d) => (d.kind === "MSR" ? 12 : 9), widthUnits: "pixels", capRounded: true, jointRounded: true,
    }),
    label("route-labels", g.routes.map((r) => ({ text: r.name, pos: midpoint(r.path) })), [...WHITE, 235], 10),
    ]),
    // phase lines
    ...(!on.control ? [] : [
    new PathLayer<{ name: string; path: LonLat[] }>({
      id: "phase-lines", data: g.phaseLines, getPath: (d) => d.path, getColor: [...WHITE, 140], getWidth: 1.5, widthUnits: "pixels",
    }),
    label("phase-labels", g.phaseLines.flatMap((p) => [
      { text: p.name, pos: along(p.path, 4000)[1] ?? p.path[0] },
      { text: p.name, pos: along(p.path, Math.max(1, totalM(p.path) - 4000))[1] ?? p.path.at(-1)! },
    ]), [...WHITE, 230], 10),
    // checkpoints
    new ScatterplotLayer<{ name: string; pos: LonLat }>({
      id: "checkpoints", data: g.checkpoints, getPosition: (d) => d.pos, getRadius: 7, radiusUnits: "pixels",
      stroked: true, filled: true, getFillColor: [13, 18, 21, 230], getLineColor: [...WHITE, 220], lineWidthUnits: "pixels", getLineWidth: 1.5,
    }),
    new TextLayer<{ name: string; pos: LonLat }>({
      id: "checkpoint-labels", data: g.checkpoints, getPosition: (d) => d.pos, getText: (d) => d.name, getSize: 9,
      getColor: [...WHITE, 230], getPixelOffset: [0, -15], fontFamily: FONT, fontWeight: 600,
      background: true, getBackgroundColor: [13, 18, 21, 210], backgroundPadding: [3, 1],
    }),
    ]),
  ];
}
