// Procedural low-poly vehicle models. Units: metres, Y up, forward = +Z.
// Each model is built from named parts so a subsystem can be highlighted.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { Part, Spinner } from "./parts";

const HALF_PI = Math.PI / 2;

/** Tracked UGV in the class of the THeMIS: two track modules (holding the
 *  batteries and drive motors) joined by a central cargo platform. */
export function TrackedUGV({ speedKmh, cargo }: { speedKmh: number; cargo: boolean }) {
  const wheelSpin = (speedKmh / 3.6) / 0.16; // rad/s for a 0.16 m road wheel
  const moving = speedKmh > 0.1;
  const roadWheelsZ = [-0.75, -0.38, 0, 0.38, 0.75];
  return (
    <group position={[0, 0, 0]}>
      {[-0.78, 0.78].map((x) => (
        <group key={x} position={[x, 0, 0]}>
          {/* track belt */}
          <Part kind="dark" position={[0, 0.34, 0]} geometry={<boxGeometry args={[0.42, 0.5, 2.3]} />} />
          <Part kind="dark" position={[0, 0.34, 1.15]} rotation={[0, 0, HALF_PI]} geometry={<cylinderGeometry args={[0.25, 0.25, 0.42, 16]} />} />
          <Part kind="dark" position={[0, 0.34, -1.15]} rotation={[0, 0, HALF_PI]} geometry={<cylinderGeometry args={[0.25, 0.25, 0.42, 16]} />} />
          {/* road wheels (outer face) */}
          {roadWheelsZ.map((z) => (
            <Spinner key={z} axis="x" speed={wheelSpin} on={moving} position={[x > 0 ? 0.22 : -0.22, 0.24, z]}>
              <Part kind="body" rotation={[0, 0, HALF_PI]} geometry={<cylinderGeometry args={[0.15, 0.15, 0.04, 14]} />} />
              <Part kind="dark" position={[x > 0 ? 0.025 : -0.025, 0.06, 0]} geometry={<boxGeometry args={[0.02, 0.05, 0.05]} />} />
            </Spinner>
          ))}
          {/* drive sprocket motor (front) */}
          <Part kind="motor" position={[x > 0 ? 0.23 : -0.23, 0.36, 1.12]} rotation={[0, 0, HALF_PI]} geometry={<cylinderGeometry args={[0.12, 0.12, 0.08, 12]} />} />
          {/* battery pack inside the track module */}
          <Part kind="battery" position={[0, 0.4, -0.05]} geometry={<boxGeometry args={[0.26, 0.26, 1.5]} />} />
          {/* track module top cover */}
          <Part kind="body" position={[0, 0.62, 0]} geometry={<boxGeometry args={[0.5, 0.06, 2.2]} />} />
        </group>
      ))}
      {/* central platform */}
      <RoundedBoxPart position={[0, 0.58, 0]} size={[1.06, 0.26, 2.0]} />
      {/* cargo */}
      {cargo && (
        <group position={[0, 0.72, -0.1]}>
          <Part kind="cargo" position={[-0.25, 0.2, 0.45]} geometry={<boxGeometry args={[0.46, 0.4, 0.6]} />} />
          <Part kind="cargo" position={[0.25, 0.2, 0.45]} geometry={<boxGeometry args={[0.46, 0.4, 0.6]} />} />
          <Part kind="cargo" position={[0, 0.2, -0.3]} geometry={<boxGeometry args={[0.96, 0.4, 0.7]} />} />
          <Part kind="dark" position={[0, 0.41, 0.1]} geometry={<boxGeometry args={[1.0, 0.02, 0.04]} />} />
        </group>
      )}
      {/* front sensor head: EO/IR + lidar */}
      <group position={[0, 0.86, 1.02]}>
        <Part kind="dark" position={[0, -0.08, 0]} geometry={<cylinderGeometry args={[0.03, 0.03, 0.16, 8]} />} />
        <Part kind="sensor" geometry={<boxGeometry args={[0.34, 0.16, 0.16]} />} />
        <Part kind="glass" position={[-0.08, 0, 0.085]} rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.045, 0.045, 0.02, 14]} />} />
        <Part kind="glass" position={[0.08, 0, 0.085]} rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.035, 0.035, 0.02, 14]} />} />
        <Spinner axis="y" speed={6} position={[0, 0.13, 0]}>
          <Part kind="sensor" geometry={<cylinderGeometry args={[0.06, 0.06, 0.08, 12]} />} />
        </Spinner>
      </group>
      {/* radio + whip antennas (rear) */}
      <group position={[0.32, 0.74, -0.85]}>
        <Part kind="radio" geometry={<boxGeometry args={[0.22, 0.14, 0.26]} />} />
        <Part kind="radio" position={[0, 0.5, 0]} geometry={<cylinderGeometry args={[0.008, 0.012, 0.9, 6]} />} />
        <Part kind="radio" position={[-0.07, 0.3, 0.06]} geometry={<cylinderGeometry args={[0.006, 0.01, 0.5, 6]} />} />
      </group>
      {/* front lights */}
      {[-0.35, 0.35].map((x) => (
        <Part key={x} kind="glass" position={[x, 0.6, 1.01]} geometry={<boxGeometry args={[0.14, 0.05, 0.02]} />} />
      ))}
    </group>
  );
}

function RoundedBoxPart({ size, position }: { size: [number, number, number]; position: [number, number, number] }) {
  // RoundedBox brings its own geometry; wrap it so it goes through <Part>.
  return (
    <Part
      kind="body"
      position={position}
      geometry={<primitive object={roundedGeometry(size)} attach="geometry" />}
    />
  );
}

const roundedCache = new Map<string, THREE.BufferGeometry>();
function roundedGeometry([w, h, d]: [number, number, number]): THREE.BufferGeometry {
  const key = `${w}|${h}|${d}`;
  let g = roundedCache.get(key);
  if (!g) {
    g = new RoundedBoxGeometry(w, h, d, 3, 0.05);
    roundedCache.set(key, g);
  }
  return g;
}

/** Fixed-wing VTOL ("quadplane"): four lift rotors on twin booms plus a pusher prop. */
export function VTOL({ flying }: { flying: boolean }) {
  return (
    <group position={[0, 0.55, 0]}>
      {/* fuselage */}
      <Part kind="body" rotation={[HALF_PI, 0, 0]} geometry={<capsuleGeometry args={[0.17, 1.1, 6, 14]} />} />
      <Part kind="glass" position={[0, 0.08, 0.55]} scale={[1, 0.6, 1.4]} geometry={<sphereGeometry args={[0.1, 14, 10]} />} />
      {/* battery and radio inside */}
      <Part kind="battery" position={[0, -0.02, 0.05]} geometry={<boxGeometry args={[0.18, 0.12, 0.6]} />} />
      <Part kind="radio" position={[0, 0.2, -0.3]} geometry={<boxGeometry args={[0.06, 0.05, 0.12]} />} />
      <Part kind="radio" position={[0, 0.34, -0.33]} rotation={[-0.4, 0, 0]} geometry={<cylinderGeometry args={[0.006, 0.01, 0.28, 6]} />} />
      {/* wing */}
      <Part kind="body" position={[0, 0.04, 0.05]} geometry={<boxGeometry args={[3.2, 0.04, 0.36]} />} />
      {[-1.6, 1.6].map((x) => (
        <Part key={x} kind="dark" position={[x, 0.09, 0.05]} geometry={<boxGeometry args={[0.03, 0.12, 0.3]} />} />
      ))}
      {/* booms with lift rotors */}
      {[-0.72, 0.72].map((x) => (
        <group key={x} position={[x, 0.02, -0.1]}>
          <Part kind="dark" rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.035, 0.035, 2.0, 10]} />} />
          {[0.72, -0.72].map((z) => (
            <group key={z} position={[0, 0.06, z]}>
              <Part kind="motor" geometry={<cylinderGeometry args={[0.055, 0.055, 0.08, 12]} />} />
              <Spinner axis="y" speed={x * z > 0 ? 40 : -40} on={flying} position={[0, 0.06, 0]}>
                <Part kind="prop" geometry={<boxGeometry args={[0.66, 0.01, 0.05]} />} />
                <Part kind="prop" rotation={[0, HALF_PI, 0]} geometry={<boxGeometry args={[0.66, 0.01, 0.05]} />} />
              </Spinner>
            </group>
          ))}
          {/* vertical fin */}
          <Part kind="body" position={[0, 0.16, -0.95]} geometry={<boxGeometry args={[0.03, 0.3, 0.22]} />} />
        </group>
      ))}
      {/* horizontal stabiliser */}
      <Part kind="body" position={[0, 0.3, -1.05]} geometry={<boxGeometry args={[1.5, 0.03, 0.2]} />} />
      {/* pusher motor + prop */}
      <group position={[0, 0, -0.78]}>
        <Part kind="motor" rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.06, 0.08, 0.12, 12]} />} />
        <Spinner axis="z" speed={50} on={flying} position={[0, 0, -0.08]}>
          <Part kind="prop" geometry={<boxGeometry args={[0.5, 0.05, 0.01]} />} />
        </Spinner>
      </group>
      {/* EO/IR gimbal ball */}
      <group position={[0, -0.2, 0.35]}>
        <Part kind="dark" position={[0, 0.06, 0]} geometry={<cylinderGeometry args={[0.03, 0.03, 0.06, 8]} />} />
        <Spinner axis="y" speed={0.6}>
          <Part kind="sensor" geometry={<sphereGeometry args={[0.09, 16, 12]} />} />
          <Part kind="glass" position={[0, -0.02, 0.08]} rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.035, 0.035, 0.02, 12]} />} />
        </Spinner>
      </group>
    </group>
  );
}

/** Quad multirotor carrying a mesh-radio relay payload. */
export function RelayQuad({ flying }: { flying: boolean }) {
  const arms = [45, 135, 225, 315].map((d) => (d * Math.PI) / 180);
  return (
    <group position={[0, 0.55, 0]} scale={1.6}>
      <RoundedBoxPart position={[0, 0, 0]} size={[0.36, 0.12, 0.36]} />
      <Part kind="battery" position={[0, 0.1, 0]} geometry={<boxGeometry args={[0.24, 0.08, 0.14]} />} />
      {arms.map((a, i) => {
        const r = 0.46;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        return (
          <group key={i}>
            <Part kind="dark" position={[x / 2, 0, z / 2]} rotation={[0, -a, 0]} geometry={<boxGeometry args={[r, 0.035, 0.05]} />} />
            <group position={[x, 0.03, z]}>
              <Part kind="motor" geometry={<cylinderGeometry args={[0.045, 0.045, 0.06, 12]} />} />
              <Spinner axis="y" speed={i % 2 ? 45 : -45} on={flying} position={[0, 0.05, 0]}>
                <Part kind="prop" geometry={<boxGeometry args={[0.42, 0.008, 0.04]} />} />
              </Spinner>
            </group>
          </group>
        );
      })}
      {/* relay payload below with whip antennas */}
      <group position={[0, -0.13, 0]}>
        <Part kind="radio" geometry={<boxGeometry args={[0.2, 0.1, 0.16]} />} />
        {[-0.07, 0.07].map((x) => (
          <Part key={x} kind="radio" position={[x, -0.2, 0]} geometry={<cylinderGeometry args={[0.005, 0.008, 0.34, 6]} />} />
        ))}
      </group>
      {/* landing skids */}
      {[-0.12, 0.12].map((x) => (
        <group key={x}>
          <Part kind="dark" position={[x, -0.12, 0.1]} rotation={[0, 0, x > 0 ? -0.3 : 0.3]} geometry={<cylinderGeometry args={[0.008, 0.008, 0.2, 6]} />} />
          <Part kind="dark" position={[x, -0.12, -0.1]} rotation={[0, 0, x > 0 ? -0.3 : 0.3]} geometry={<cylinderGeometry args={[0.008, 0.008, 0.2, 6]} />} />
          <Part kind="dark" position={[x * 1.45, -0.21, 0]} rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.01, 0.01, 0.36, 6]} />} />
        </group>
      ))}
    </group>
  );
}

/** Unmanned surface vessel: ~3 m planing hull, sensor mast with radar, outboard drive. */
export function USV({ speedKmh }: { speedKmh: number }) {
  const moving = speedKmh > 0.1;
  return (
    <group position={[0, 0.25, 0]}>
      {/* hull: box aft, triangular bow */}
      <Part kind="body" position={[0, 0, -0.2]} geometry={<boxGeometry args={[1.1, 0.42, 2.2]} />} />
      <Part kind="body" position={[0, 0.21, 0.9]} rotation={[HALF_PI, 0, 0]} geometry={<primitive object={bowGeometry()} attach="geometry" />} />
      <Part kind="dark" position={[0, -0.2, 0.1]} geometry={<boxGeometry args={[1.12, 0.06, 2.9]} />} />
      {/* deck + payload hatch */}
      <Part kind="dark" position={[0, 0.22, -0.2]} geometry={<boxGeometry args={[1.0, 0.03, 2.0]} />} />
      <Part kind="cargo" position={[0, 0.32, -0.45]} geometry={<boxGeometry args={[0.7, 0.18, 0.8]} />} />
      {/* battery bank inside the hull */}
      <Part kind="battery" position={[0, -0.02, -0.3]} geometry={<boxGeometry args={[0.7, 0.26, 1.2]} />} />
      {/* sensor mast */}
      <group position={[0, 0.24, 0.45]}>
        <Part kind="dark" position={[0, 0.35, 0]} geometry={<boxGeometry args={[0.1, 0.7, 0.1]} />} />
        <Part kind="sensor" position={[0, 0.5, 0.08]} geometry={<boxGeometry args={[0.22, 0.14, 0.12]} />} />
        <Part kind="glass" position={[0, 0.5, 0.15]} rotation={[HALF_PI, 0, 0]} geometry={<cylinderGeometry args={[0.04, 0.04, 0.02, 12]} />} />
        <Spinner axis="y" speed={3} position={[0, 0.78, 0]}>
          <Part kind="sensor" geometry={<boxGeometry args={[0.6, 0.05, 0.08]} />} />
        </Spinner>
        <Part kind="radio" position={[0.18, 0.8, -0.05]} geometry={<cylinderGeometry args={[0.006, 0.01, 0.6, 6]} />} />
        <Part kind="radio" position={[-0.18, 0.7, -0.05]} geometry={<cylinderGeometry args={[0.025, 0.025, 0.3, 8]} />} />
      </group>
      {/* outboard electric drive */}
      <group position={[0, 0.0, -1.38]}>
        <Part kind="motor" position={[0, 0.15, 0]} geometry={<boxGeometry args={[0.3, 0.34, 0.26]} />} />
        <Part kind="dark" position={[0, -0.2, 0]} geometry={<boxGeometry args={[0.08, 0.4, 0.12]} />} />
        <Spinner axis="z" speed={30} on={moving} position={[0, -0.36, -0.08]}>
          <Part kind="prop" geometry={<boxGeometry args={[0.24, 0.04, 0.01]} />} />
          <Part kind="prop" rotation={[0, 0, HALF_PI]} geometry={<boxGeometry args={[0.24, 0.04, 0.01]} />} />
        </Spinner>
      </group>
    </group>
  );
}

let bow: THREE.ExtrudeGeometry | null = null;
/** Pointed bow: a triangle (beam 1.1 m, length 0.8 m) extruded to hull height, joined to the hull front. */
function bowGeometry(): THREE.ExtrudeGeometry {
  if (!bow) {
    const shape = new THREE.Shape();
    shape.moveTo(-0.55, 0);
    shape.lineTo(0.55, 0);
    shape.lineTo(0, 0.8);
    shape.closePath();
    bow = new THREE.ExtrudeGeometry(shape, { depth: 0.42, bevelEnabled: false });
  }
  return bow;
}
