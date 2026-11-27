// Road graph loading and time-optimal A* routing for UGVs.
import { readFileSync } from "node:fs";
import {
  ROUGH_SPEED, UGV_SPEED_KMH, haversineM, type LonLat, type RoadClass, type RoadGraph, type Roughness,
} from "@shepherd/shared";

export interface Route {
  /** full geometry along the roads */
  path: LonLat[];
  /** speed for each segment path[i] → path[i+1], km/h (road class × surface roughness, 20 km/h reference vehicle) */
  segSpeed: number[];
  /** road edge of each segment path[i] → path[i+1]; -1 for the off-road legs at both ends */
  segEdge: number[];
  lengthM: number;
  etaS: number;
}

interface Adj { to: number; edge: number; reverse: boolean }

export class Roads {
  readonly g: RoadGraph;
  private adj: Adj[][];

  constructor(file: string) {
    this.g = JSON.parse(readFileSync(file, "utf8")) as RoadGraph;
    this.adj = this.g.nodes.map(() => []);
    this.g.edges.forEach(([a, b], i) => {
      this.adj[a].push({ to: b, edge: i, reverse: false });
      this.adj[b].push({ to: a, edge: i, reverse: true });
    });
    this.main = this.largestComponent();
    // spatial grid over the connected nodes (~1.1 km cells) so nearestNode doesn't scan every junction
    this.g.nodes.forEach((n, i) => {
      if (!this.main[i]) return;
      const k = this.cellKey(n);
      let c = this.grid.get(k);
      if (!c) this.grid.set(k, (c = []));
      c.push(i);
    });
  }

  private grid = new Map<string, number[]>();
  private static readonly CELL = 0.01; // degrees
  private cellKey(p: LonLat) { return `${Math.floor(p[0] / Roads.CELL)},${Math.floor(p[1] / Roads.CELL)}`; }

  /** Nodes of the largest connected road network; snapping is limited to these. */
  private main: Uint8Array;

  private largestComponent(): Uint8Array {
    const comp = new Int32Array(this.g.nodes.length).fill(-1);
    const sizes: number[] = [];
    for (let s = 0; s < comp.length; s++) {
      if (comp[s] !== -1 || this.adj[s].length === 0) continue;
      const id = sizes.length;
      let n = 0;
      const stack = [s];
      comp[s] = id;
      while (stack.length) {
        const u = stack.pop()!;
        n++;
        for (const a of this.adj[u]) if (comp[a.to] === -1) { comp[a.to] = id; stack.push(a.to); }
      }
      sizes.push(n);
    }
    const best = sizes.indexOf(Math.max(...sizes));
    return Uint8Array.from(comp, (c) => (c === best ? 1 : 0));
  }

  /** Reference speed on an edge: road class limit × surface roughness. */
  private speed(edge: number): number {
    const cls = this.g.classes[this.g.edges[edge][3]] as RoadClass;
    return (UGV_SPEED_KMH[cls] ?? 10) * ROUGH_SPEED[this.roughness(edge)];
  }

  /** Surface roughness grade of an edge (0 smooth … 3 very rough). */
  roughness(edge: number): Roughness {
    return (this.g.edges[edge][4] ?? 0) as Roughness;
  }

  /** Nearest graph node that has at least one road attached. */
  nearestNode(p: LonLat): number {
    let best = -1, bestD = Infinity;
    const cosLat = Math.cos((p[1] * Math.PI) / 180);
    const cx = Math.floor(p[0] / Roads.CELL), cy = Math.floor(p[1] / Roads.CELL);
    // search rings of cells outward until a node is found and the next ring can't be closer
    for (let r = 0; r < 60; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        for (const i of this.grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const n = this.g.nodes[i];
          const ex = (n[0] - p[0]) * cosLat, ey = n[1] - p[1];
          const d = ex * ex + ey * ey;
          if (d < bestD) { bestD = d; best = i; }
        }
      }
      if (best >= 0 && Math.sqrt(bestD) < r * Roads.CELL * cosLat) break;
    }
    return best;
  }

  /** Midpoint of an edge (for coverage / constraint lookups). */
  edgeMid(edge: number): LonLat {
    const [a, b] = this.g.edges[edge];
    const na = this.g.nodes[a], nb = this.g.nodes[b];
    return [(na[0] + nb[0]) / 2, (na[1] + nb[1]) / 2];
  }

  /** Fastest route between two points (snapped to the nearest road nodes).
   *  `edgeFactor` multiplies an edge's travel time: >1 to avoid it, Infinity to forbid it. */
  route(from: LonLat, to: LonLat, edgeFactor?: (edge: number) => number): Route & { edges: number[] } | null {
    const s = this.nearestNode(from), t = this.nearestNode(to);
    const goal = this.g.nodes[t];
    const vmax = 20 / 3.6; // m/s, admissible heuristic
    const h = (i: number) => haversineM(this.g.nodes[i], goal) / vmax;

    const gScore = new Map<number, number>([[s, 0]]);
    const came = new Map<number, Adj>();
    const open = new MinHeap();
    open.push(s, h(s));
    const closed = new Set<number>();
    while (open.size) {
      const cur = open.pop()!;
      if (cur === t) break;
      if (closed.has(cur)) continue;
      closed.add(cur);
      const gc = gScore.get(cur)!;
      for (const a of this.adj[cur]) {
        const [, , len] = this.g.edges[a.edge];
        const factor = edgeFactor ? edgeFactor(a.edge) : 1;
        if (!Number.isFinite(factor)) continue;
        const ng = gc + (len / (this.speed(a.edge) / 3.6)) * factor;
        if (ng < (gScore.get(a.to) ?? Infinity)) {
          gScore.set(a.to, ng);
          came.set(a.to, { to: cur, edge: a.edge, reverse: a.reverse });
          open.push(a.to, ng + h(a.to));
        }
      }
    }
    if (!gScore.has(t)) return null;

    // Walk back, then expand edges into geometry.
    const steps: Adj[] = [];
    for (let n = t; n !== s; ) {
      const c = came.get(n)!;
      steps.push(c);
      n = c.to;
    }
    steps.reverse();
    const path: LonLat[] = [from, this.g.nodes[s]];
    const segSpeed: number[] = [12]; // off-road leg from the start point to the road
    const segEdge: number[] = [-1];
    for (const st of steps) {
      const [a, b] = this.g.edges[st.edge];
      const shape = this.g.shapes[st.edge];
      const pts = st.reverse ? [...shape].reverse() : shape;
      const end = st.reverse ? this.g.nodes[a] : this.g.nodes[b];
      const v = this.speed(st.edge);
      for (const p of [...pts, end]) { path.push(p); segSpeed.push(v); segEdge.push(st.edge); }
    }
    path.push(to);
    segSpeed.push(12);
    segEdge.push(-1);
    let lengthM = 0, etaS = 0;
    for (let i = 1; i < path.length; i++) {
      const d = haversineM(path[i - 1], path[i]);
      lengthM += d;
      etaS += d / (segSpeed[i - 1] / 3.6);
    }
    return { path, segSpeed, segEdge, lengthM, etaS, edges: steps.map((s) => s.edge) };
  }
}

class MinHeap {
  private k: number[] = [];
  private p: number[] = [];
  get size() { return this.k.length; }
  push(key: number, prio: number) {
    this.k.push(key); this.p.push(prio);
    let i = this.k.length - 1;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (this.p[j] <= this.p[i]) break;
      this.swap(i, j); i = j;
    }
  }
  pop(): number | undefined {
    if (!this.k.length) return undefined;
    const top = this.k[0];
    const lk = this.k.pop()!, lp = this.p.pop()!;
    if (this.k.length) {
      this.k[0] = lk; this.p[0] = lp;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.k.length && this.p[l] < this.p[m]) m = l;
        if (r < this.k.length && this.p[r] < this.p[m]) m = r;
        if (m === i) break;
        this.swap(i, m); i = m;
      }
    }
    return top;
  }
  private swap(i: number, j: number) {
    [this.k[i], this.k[j]] = [this.k[j], this.k[i]];
    [this.p[i], this.p[j]] = [this.p[j], this.p[i]];
  }
}
