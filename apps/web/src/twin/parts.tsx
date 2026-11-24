// Rendering primitives for the 3D digital twins.
// Every mesh is a <Part kind=…>. The kind decides how it looks in each mode:
//  - realistic: painted materials (military olive, dark polymer, glass)
//  - xray: translucent yellow hologram shell with glowing edges; subsystems
//    (battery, radio, motor, sensor) render solid in their health colour.
import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import { useFrame } from "@react-three/fiber";
import { Edges } from "@react-three/drei";
import * as THREE from "three";

export type Mode = "real" | "xray";
export type Health = "ok" | "warn" | "crit";
export type Subsystem = "battery" | "radio" | "motor" | "sensor";
export type Kind = "body" | "dark" | "glass" | "cargo" | "prop" | Subsystem;

export interface TwinCtx {
  mode: Mode;
  health: Record<Subsystem, Health>;
}
export const Ctx = createContext<TwinCtx>({
  mode: "real",
  health: { battery: "ok", radio: "ok", motor: "ok", sensor: "ok" },
});

const ACCENT = "#DFB844";
const HEALTH_COLOR: Record<Health, string> = { ok: "#50D477", warn: "#F09D24", crit: "#C12D30" };
const SUBSYSTEMS: Kind[] = ["battery", "radio", "motor", "sensor"];

const REAL: Record<Kind, THREE.MeshStandardMaterialParameters> = {
  body: { color: "#7d8664", roughness: 0.62, metalness: 0.2 }, // NATO green, lightened for the dark UI
  dark: { color: "#3c4247", roughness: 0.55, metalness: 0.35 },
  glass: { color: "#0d1418", roughness: 0.04, metalness: 1.0 },
  cargo: { color: "#a39470", roughness: 0.85, metalness: 0.05 },
  prop: { color: "#2c3134", roughness: 0.45, metalness: 0.3 },
  battery: { color: "#4a5150", roughness: 0.6, metalness: 0.3 },
  radio: { color: "#55604f", roughness: 0.5, metalness: 0.4 },
  motor: { color: "#8a9096", roughness: 0.3, metalness: 0.85 },
  sensor: { color: "#3d4448", roughness: 0.35, metalness: 0.6 },
};

/** A mesh whose look depends on the twin's mode and the health of its subsystem. */
export function Part({ kind, geometry, children, ...rest }: {
  kind: Kind;
  geometry: ReactNode;
  children?: ReactNode;
} & Omit<JSX.IntrinsicElements["mesh"], "geometry">) {
  const { mode, health } = useContext(Ctx);
  const sub = SUBSYSTEMS.includes(kind) ? (kind as Subsystem) : null;
  const h = sub ? health[sub] : "ok";
  const mat = useRef<THREE.MeshBasicMaterial>(null);

  // Critical parts pulse.
  useFrame(({ clock }) => {
    if (mat.current && h === "crit") mat.current.opacity = 0.45 + 0.45 * Math.abs(Math.sin(clock.elapsedTime * 4));
  });

  if (mode === "real") {
    // In realistic mode a failing part still shows a red emissive glow.
    const p = REAL[kind];
    return (
      <mesh castShadow receiveShadow {...rest}>
        {geometry}
        <meshStandardMaterial {...p} emissive={sub && h !== "ok" ? HEALTH_COLOR[h] : "#000"} emissiveIntensity={sub && h !== "ok" ? 0.9 : 0} />
        {children}
      </mesh>
    );
  }
  if (sub) {
    return (
      <mesh {...rest}>
        {geometry}
        <meshBasicMaterial ref={mat} color={HEALTH_COLOR[h]} transparent opacity={h === "ok" ? 0.35 : 0.8} depthWrite={false} />
        <Edges color={HEALTH_COLOR[h]} threshold={20} />
        {children}
      </mesh>
    );
  }
  return (
    <mesh {...rest}>
      {geometry}
      <meshBasicMaterial color={ACCENT} transparent opacity={0.05} depthWrite={false} blending={THREE.AdditiveBlending} />
      <Edges color={ACCENT} threshold={20} />
      {children}
    </mesh>
  );
}

/** Group that spins around a local axis while `on`; rad/s. */
export function Spinner({ axis = "y", speed, on = true, children, ...rest }: {
  axis?: "x" | "y" | "z"; speed: number; on?: boolean; children: ReactNode;
} & JSX.IntrinsicElements["group"]) {
  const g = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (g.current && on) g.current.rotation[axis] += speed * dt;
  });
  return <group ref={g} {...rest}>{children}</group>;
}

/** Memoised geometry args helper to avoid re-creating arrays every render. */
export function useArgs<T>(f: () => T, deps: unknown[] = []): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(f, deps);
}
