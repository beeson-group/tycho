import * as THREE from 'three';
import type { SetData } from '../evaluate/sets.js';
import type { Rgb } from './colors.js';

const VERTEX = `
uniform mat3 uTurn;
uniform vec3 uSquash;
attribute float shade;
varying vec3 vNormal;
varying vec3 vSight;
varying float vShade;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vNormal = uSquash * (uTurn * normal);
  vSight = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : cameraPosition - world.xyz;
  vShade = shade;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uFade;
uniform float uRim;
uniform float uPixel;
varying vec3 vNormal;
varying vec3 vSight;
varying float vShade;
void main() {
  float toward = dot(normalize(vSight), vNormal);
  float facing = abs(toward);
  float through = pow(1.0 - min(uOpacity, 0.999), vShade / max(facing, 0.04));
  float width = 1.0 / (max(length(vec2(dFdx(toward), dFdy(toward))), 1e-6) * uPixel);
  float inside = 0.5 * facing * width;
  float rim = uRim * min(vShade, 1.0) * exp(-0.4 * inside) * smoothstep(1.0, 6.0, width);
  gl_FragColor = vec4(uColor, (1.0 - through * (1.0 - rim)) * smoothstep(0.0, 1.5, inside) * uFade);
}
`;

export function sheetGeometry(set: SetData, positions: ArrayLike<number>, shade: ArrayLike<number> | null): THREE.BufferGeometry {
  const n = set.count(0);
  const m = set.trajectories;
  const at = (t: number, i: number) => 3 * (((t + m) % m) * n + i);
  const areas = new Float32Array(3 * m * n);
  const along = new THREE.Vector3();
  const across = new THREE.Vector3();
  const between = (a: number, b: number, out: THREE.Vector3) =>
    out.set(positions[b]! - positions[a]!, positions[b + 1]! - positions[a + 1]!, positions[b + 2]! - positions[a + 2]!);
  for (let i = 0; i < n; i++) {
    let spacing = 0;
    for (let t = 0; t < m; t++) spacing += between(at(t, i), at(t + 1, i), across).length() / m;
    for (let t = 0; t < m; t++) {
      between(at(t, Math.max(0, i - 1)), at(t, Math.min(n - 1, i + 1)), along);
      between(at(t - 1, i), at(t + 1, i), across);
      const least = 2 * spacing * along.length();
      areas.set(least > 0 ? along.cross(across).divideScalar(least).toArray() : [0, 0, 0], at(t, i));
    }
  }
  const index = new Uint32Array(6 * m * (n - 1));
  let k = 0;
  for (let t = 0; t < m; t++) {
    const [a, b] = [t * n, ((t + 1) % m) * n];
    for (let i = 0; i < n - 1; i++) {
      index.set([a + i, b + i, a + i + 1, a + i + 1, b + i, b + i + 1], k);
      k += 6;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(areas, 3));
  g.setAttribute('shade', new THREE.BufferAttribute(shade === null ? new Float32Array(m * n).fill(1) : Float32Array.from(shade), 1));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

export class Sheet {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly turn = new THREE.Matrix3();
  private readonly squash = new THREE.Vector3(1, 1, 1);

  constructor(geometry: THREE.BufferGeometry, color: Rgb, fade: THREE.IUniform) {
    const uniforms = {
      uTurn: { value: this.turn },
      uSquash: { value: this.squash },
      uColor: { value: new THREE.Vector3(...color) },
      uOpacity: { value: 0 },
      uFade: fade,
      uRim: { value: 0 },
      uPixel: { value: 1 },
    };
    const look = { transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide };
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, ...look }));
    this.mesh.frustumCulled = false;
    this.mesh.onBeforeRender = (renderer, scene) => {
      uniforms.uPixel.value = renderer.getPixelRatio();
      this.turn.setFromMatrix4(this.mesh.parent!.matrix);
      this.turn.multiplyScalar(1 / Math.cbrt(Math.abs(this.turn.determinant()) || 1));
      const { x, y, z } = scene.scale;
      const most = Math.max(y * z, x * z, x * y);
      this.squash.set((y * z) / most, (x * z) / most, (x * y) / most);
    };
  }

  setOpacity(opacity: number, rim: number): void {
    this.mesh.material.uniforms.uOpacity!.value = opacity;
    this.mesh.material.uniforms.uRim!.value = rim;
  }

  dispose(): void {
    this.mesh.material.dispose();
  }
}
