import { useEffect, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { ContactShadows, Environment, Grid, Html, Lightformer, Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { isAir } from "@shepherd/shared";
import { useStore } from "../store";
import type { VehicleState } from "@shepherd/shared";
import { Ctx, type Health, type Mode, type Subsystem } from "./parts";
import { RelayQuad, TrackedUGV, USV, VTOL } from "./models";

const lvl = (x: number, warn: number, crit: number): Health => (x < crit ? "crit" : x < warn ? "warn" : "ok");

/** Subsystem health derived from telemetry (fault injection will add to this). */
export function healthOf(v: VehicleState): Record<Subsystem, Health> {
  const f = (s: Subsystem, h: Health): Health => (v.faults?.includes(s) ? "crit" : h);
  return {
    battery: f("battery", lvl(v.energy, 0.3, 0.2)),
    radio: f("radio", v.jammed ? "crit" : lvl(v.link, 0.4, 0.2)),
    motor: f("motor", "ok"),
    sensor: f("sensor", v.jammed ? "warn" : "ok"),
  };
}

function Model({ v }: { v: VehicleState }) {
  // Nothing animates on an offline twin: we no longer know what the vehicle is doing.
  const moving = v.contact && !["holding", "lost", "landed", "down", "stranded", "lost-link"].includes(v.status);
  if (!v.contact) v = { ...v, spd: 0 };
  switch (v.type) {
    case "ugv.tracked": return <TrackedUGV speedKmh={v.spd} cargo={!!v.payload} />;
    case "uav.vtol": return <VTOL flying={moving} />;
    case "uav.multirotor": return <RelayQuad flying={moving} />;
    case "usv.surface": return <USV speedKmh={v.spd} />;
  }
}

const DEG = Math.PI / 180;

/** Visual lift for aircraft: log-scaled so 50 m and 450 m are both readable. */
const liftFor = (v: VehicleState) => (isAir(v.type) ? Math.min(1.3, 0.35 * Math.log10(1 + v.alt)) : 0);

/** Applies live IMU roll/pitch (1:1, smoothed) and altitude lift to the model. */
function AttitudeRig({ v, children }: { v: VehicleState; children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  const target = { roll: v.imu.roll * DEG, pitch: v.imu.pitch * DEG, lift: liftFor(v) };
  useFrame((_, dt) => {
    if (!g.current) return;
    const k = 1 - Math.exp(-dt * 6);
    // Forward is +Z: nose-up pitch is a negative X rotation; right-wing-down roll is +Z.
    g.current.rotation.x += (-target.pitch - g.current.rotation.x) * k;
    g.current.rotation.z += (target.roll - g.current.rotation.z) * k;
    g.current.position.y += (target.lift - g.current.position.y) * k;
  });
  return <group ref={g}>{children}</group>;
}

/** Animated water surface for surface vessels (gentle river chop). */
function Water({ mode }: { mode: Mode }) {
  const geo = useRef<THREE.PlaneGeometry>(null);
  const base = useRef<Float32Array | null>(null);
  useFrame(({ clock }) => {
    const g = geo.current;
    if (!g) return;
    const pos = g.attributes.position as THREE.BufferAttribute;
    if (!base.current) base.current = Float32Array.from(pos.array as Float32Array);
    const t = clock.elapsedTime;
    for (let i = 0; i < pos.count; i++) {
      const x = base.current[i * 3], y = base.current[i * 3 + 1];
      pos.setZ(i, 0.035 * Math.sin(x * 2.1 + t * 1.6) + 0.025 * Math.sin(y * 3.3 - t * 1.2) + 0.015 * Math.sin((x + y) * 5 + t * 2.4));
    }
    pos.needsUpdate = true;
    g.computeVertexNormals();
  });
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.1, 0]} receiveShadow>
      <planeGeometry ref={geo} args={[14, 14, 70, 70]} />
      {mode === "xray" ? (
        <meshBasicMaterial color="#DFB844" wireframe transparent opacity={0.18} />
      ) : (
        <meshStandardMaterial color="#1c4252" roughness={0.38} metalness={0.25} transparent opacity={0.92} />
      )}
    </mesh>
  );
}

/** Dashed drop line from the aircraft to the ground with an AGL label. */
function AltitudeStalk({ v, mode }: { v: VehicleState; mode: Mode }) {
  if (!isAir(v.type)) return null;
  const top = 0.45 + liftFor(v);
  return (
    <group>
      <Line points={[[0, 0.02, 0], [0, top, 0]]} color={mode === "xray" ? "#DFB844" : "#EBF3F7"} dashed dashSize={0.06} gapSize={0.05} lineWidth={1} transparent opacity={0.7} />
      <Html position={[0.08, top / 2, 0]} className="twin-label" center={false} zIndexRange={[5, 0]}>
        AGL {v.alt} m
      </Html>
    </group>
  );
}

export function TwinCanvas({ v, mode, height = 210 }: { v: VehicleState; mode: Mode; height?: number }) {
  const health = healthOf(v);
  return (
    <div className={`twin ${mode} ${v.contact ? "" : "offline"}`} style={{ height }}>
      {!v.contact && (
        <div className="twin-offline">
          <span>NO CONTACT</span>
          <small>{v.status === "stranded" ? "BATTERY DEPLETED" : v.status === "down" ? "FORCED LANDING" : "LINK LOST"}</small>
        </div>
      )}
      <Canvas shadows dpr={[1, 2]} camera={{ position: [3.3, 2.1, 3.6], fov: 34 }} gl={{ antialias: true, preserveDrawingBuffer: true }}>
        <Ctx.Provider value={{ mode, health }}>
          <ambientLight intensity={0.9} />
          <hemisphereLight args={["#e6eef5", "#2a2c2e", 1.1]} />
          <directionalLight position={[4, 7, 3]} intensity={3.2} castShadow shadow-mapSize={[1024, 1024]} />
          <directionalLight position={[-5, 3, -4]} intensity={1.6} color="#b8c8ff" />
          <directionalLight position={[0, 2, -6]} intensity={1.2} color="#ffe7b0" />
          {/* studio reflections generated in-scene (no HDR download) */}
          <Environment resolution={64}>
            <Lightformer intensity={2.5} position={[0, 5, -4]} scale={[10, 4, 1]} />
            <Lightformer intensity={1.5} position={[-5, 2, 2]} rotation-y={Math.PI / 2} scale={[6, 2, 1]} />
            <Lightformer intensity={1} position={[5, 1, 0]} rotation-y={-Math.PI / 2} scale={[6, 2, 1]} color="#dfb844" />
          </Environment>
          <group rotation={[0, -0.6, 0]}>
            <AttitudeRig v={v}>
              <Model v={v} />
            </AttitudeRig>
          </group>
          <AltitudeStalk v={v} mode={mode} />
          {v.type === "usv.surface" && <Water mode={mode} />}
          <Grid visible={v.type !== "usv.surface"}
            position={[0, 0, 0]} args={[12, 12]} cellSize={0.25} sectionSize={1}
            cellColor={mode === "xray" ? "#3a3420" : "#22282b"} sectionColor={mode === "xray" ? "#8a7430" : "#3a4246"}
            fadeDistance={9} fadeStrength={1.5} infiniteGrid
          />
          {mode === "real" && v.type !== "usv.surface" && <ContactShadows position={[0, 0.001, 0]} opacity={0.6} scale={6} blur={2.2} far={2} />}
          <OrbitControls autoRotate autoRotateSpeed={1.1} enablePan={false} minDistance={2.5} maxDistance={9} target={[0, 0.5 + liftFor(v) / 2, 0]} maxPolarAngle={1.45} />
        </Ctx.Provider>
      </Canvas>
    </div>
  );
}

const SUB_LABEL: Record<Subsystem, string> = { battery: "POWER", radio: "COMMS", motor: "DRIVE", sensor: "SENSORS" };

/** Twin with REAL / X-RAY toggle and a subsystem health list. Switches to X-ray when a subsystem goes critical. */
export function VehicleTwin({ v }: { v: VehicleState }) {
  const [mode, setMode] = useState<Mode>("real");
  const cameraOn = useStore((s) => s.cameraOn);
  const setCameraOn = useStore((s) => s.setCameraOn);
  const health = healthOf(v);
  const critical = Object.values(health).includes("crit") && v.contact;
  useEffect(() => { if (critical) setMode("xray"); }, [critical]);
  const detail: Record<Subsystem, string> = {
    battery: `${Math.round(v.energy * 100)}%`,
    radio: v.linkVia ? `${Math.round(v.link * 100)}% · ${v.linkVia}` : "NO LINK",
    motor: v.spd > 0 ? `${v.spd.toFixed(0)} km/h` : "idle",
    sensor: "nominal",
  };
  return (
    <section className="twin-wrap">
      <TwinCanvas v={v} mode={mode} />
      <div className="twin-toggle">
        {(["real", "xray"] as Mode[]).map((m) => (
          <button key={m} className={m === mode ? "on" : ""} onClick={() => setMode(m)}>{m === "real" ? "REAL" : "X-RAY"}</button>
        ))}
        <span className="sep" />
        <button className={cameraOn ? "on cam" : "cam"} onClick={() => setCameraOn(!cameraOn)} title="Toggle the onboard camera feed">◉ CAM</button>
      </div>
      <ul className="subsystems">
        {(Object.keys(SUB_LABEL) as Subsystem[]).map((s) => (
          <li key={s} className={health[s]}>
            <span className="dot" />
            <span className="label">{SUB_LABEL[s]}</span>
            <span className="mono">{detail[s]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** ?twins — every model side by side in both modes, for review. */
export function TwinGallery() {
  const base = {
    pos: [0, 0] as [number, number], alt: 0, altMsl: 150, ground: 150, vs: 0, hdg: 0, energy: 0.8, link: 0.9,
    linkVia: "FSP", linkTo: null, order: "", rssi: -55, contact: true, lastContact: 0, jammed: false, taskId: null,
    faults: [] as VehicleState["faults"],
    imu: { roll: 0, pitch: 0, yawRate: 0, ax: 0, ay: 0, az: 1 },
    gnss: { fix: "3D" as const, sats: 14, hdop: 0.8 },
    power: { voltage: 48, current: 30, tempC: 30 },
  };
  const fleet: VehicleState[] = [
    { ...base, id: "ROVER-3", type: "ugv.tracked", spd: 18, status: "moving", payload: { kind: "ammo", kg: 600 } },
    { ...base, id: "HAWK-2", type: "uav.vtol", spd: 60, status: "moving" },
    { ...base, id: "RELAY-2", type: "uav.multirotor", spd: 40, status: "orbiting" },
    { ...base, id: "SKIFF-1", type: "usv.surface", spd: 20, status: "moving" },
  ];
  const faulty = fleet.map((v, i) => ({ ...v, energy: i % 2 ? 0.5 : 0.15, link: i % 2 ? 0.1 : 0.9 }));
  return (
    <div className="gallery">
      {fleet.map((v) => (
        <figure key={v.id}><TwinCanvas v={v} mode="real" height={300} /><figcaption>{v.id} · {v.type} · REAL</figcaption></figure>
      ))}
      {faulty.map((v) => (
        <figure key={v.id + "x"}><TwinCanvas v={v} mode="xray" height={300} /><figcaption>{v.id} · X-RAY · {v.energy < 0.2 ? "battery critical" : "comms critical"}</figcaption></figure>
      ))}
    </div>
  );
}
