// Schematic fleet assignment shared by the slide and the seed search: vehicles (drone / rover / boat), tasks with a
// required capability, priority and deadline; greedy (most urgent first, nearest able vehicle) vs optimal
// (Hungarian on lateness-weighted time). Distances in km on a 100 x 60 km box.
(function (root) {
  function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const TYPES = { drone: { kmh: 60, can: ["recon", "relay", "light"] }, rover: { kmh: 18, can: ["heavy", "light"] }, boat: { kmh: 25, can: ["river", "recon"] } };
  const NEEDS = ["heavy", "heavy", "light", "recon", "relay", "river", "heavy", "light"];
  function instance(seed, nV = 24, nT = 14) {
    const r = rng(seed);
    const vehicles = [];
    for (let i = 0; i < nV; i++) {
      const type = i < 10 ? "drone" : i < 20 ? "rover" : "boat";
      vehicles.push({ id: `${type[0].toUpperCase()}${i}`, type, x: 5 + r() * 90, y: type === "boat" ? 25 + r() * 10 : 5 + r() * 50 });
    }
    const tasks = [];
    for (let j = 0; j < nT; j++) {
      const need = NEEDS[Math.floor(r() * NEEDS.length)], p = r() < 0.35 ? 1 : r() < 0.7 ? 2 : 3;
      tasks.push({ id: `T${j}`, need, p, x: 5 + r() * 90, y: need === "river" ? 25 + r() * 10 : 5 + r() * 50, due: p === 1 ? 45 : p === 2 ? 90 : 180 });
    }
    return { vehicles, tasks };
  }
  const W = { 1: 10, 2: 3, 3: 1 };
  function eta(v, t) { return (Math.hypot(v.x - t.x, v.y - t.y) / TYPES[v.type].kmh) * 60; }
  function able(v, t) { return TYPES[v.type].can.includes(t.need); }
  function cost(v, t) { if (!able(v, t)) return Infinity; const e = eta(v, t); return W[t.p] * (e + 20 * Math.max(0, e - t.due)); }
  function greedy({ vehicles, tasks }) {
    const used = new Set(), out = {};
    for (const t of [...tasks].sort((a, b) => a.p - b.p)) {
      let best = null;
      for (const v of vehicles) if (!used.has(v.id) && able(v, t) && (!best || eta(v, t) < eta(best, t))) best = v;
      if (best) { used.add(best.id); out[t.id] = best.id; }
    }
    return out;
  }
  // Hungarian (rows = tasks, cols = vehicles + one "unserved" column per task)
  function optimal({ vehicles, tasks }) {
    const n = tasks.length, m = vehicles.length + n, BIG = 1e7;
    const a = tasks.map((t, i) => [...vehicles.map((v) => Math.min(BIG, cost(v, t))), ...tasks.map((_, k) => (k === i ? W[t.p] * 5000 : BIG * 10))]);
    const u = Array(n + 1).fill(0), v = Array(m + 1).fill(0), p = Array(m + 1).fill(0), way = Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      p[0] = i; let j0 = 0; const minv = Array(m + 1).fill(Infinity), used = Array(m + 1).fill(false);
      do {
        used[j0] = true; const i0 = p[j0]; let delta = Infinity, j1 = 0;
        for (let j = 1; j <= m; j++) if (!used[j]) { const c = a[i0 - 1][j - 1] - u[i0] - v[j]; if (c < minv[j]) { minv[j] = c; way[j] = j0; } if (minv[j] < delta) { delta = minv[j]; j1 = j; } }
        for (let j = 0; j <= m; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
        j0 = j1;
      } while (p[j0] !== 0);
      do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const out = {};
    for (let j = 1; j <= vehicles.length; j++) if (p[j]) { const t = tasks[p[j] - 1]; if (able(vehicles[j - 1], t)) out[t.id] = vehicles[j - 1].id; }
    return out;
  }
  function score(inst, plan) {
    let late = 0, lateP1 = 0, unserved = 0, unservedP1 = 0, time = 0;
    for (const t of inst.tasks) {
      const vid = plan[t.id];
      if (!vid) { unserved++; if (t.p === 1) unservedP1++; continue; }
      const e = eta(inst.vehicles.find((v) => v.id === vid), t); time += e;
      if (e > t.due) { late++; if (t.p === 1) lateP1++; }
    }
    return { late, lateP1, unserved, unservedP1, time: Math.round(time), onTime: inst.tasks.length - late - unserved };
  }
  function possiblePlans({ vehicles, tasks }) { return tasks.reduce((n, t) => n * (vehicles.filter((v) => able(v, t)).length + 1), 1); }
  root.Fleet = { instance, greedy, optimal, score, eta, able, possiblePlans, TYPES };
})(typeof window !== "undefined" ? window : globalThis);
