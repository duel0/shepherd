import { create } from "zustand";
import type { LonLat, ServerMessage, Site, VehicleState } from "@shepherd/shared";

interface State {
  connected: boolean;
  scenario: { id: string; name: string; start: string } | null;
  sites: Site[];
  routes: Record<string, LonLat[]>;
  vehicles: VehicleState[];
  t: number;
  speed: number;
  selectedId: string | null;
  setConnected: (c: boolean) => void;
  apply: (m: ServerMessage) => void;
  select: (id: string | null) => void;
}

export const useStore = create<State>((set) => ({
  connected: false,
  scenario: null,
  sites: [],
  routes: {},
  vehicles: [],
  t: 0,
  speed: 1,
  selectedId: null,
  setConnected: (connected) => set({ connected }),
  select: (selectedId) => set({ selectedId }),
  apply: (m) => {
    if (m.type === "init") set({ scenario: m.scenario, sites: m.sites, routes: m.routes });
    else if (m.type === "routes") set({ routes: m.routes });
    else if (m.type === "tick") set({ t: m.t, speed: m.speed, vehicles: m.vehicles });
  },
}));
