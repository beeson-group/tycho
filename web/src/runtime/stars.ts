import * as THREE from 'three';
import type { DataStore } from '../container.js';
import { TrajectoryClock } from '../evaluate/clock.js';
import { STAR_COLUMNS, starAxes, starRows, type LayerEnv, type Reference } from '../evaluate/layers.js';
import { opacityAt, timeAt } from '../evaluate/timeline.js';
import type { StarsLayer } from '../scene.js';
import { hexRgb, type Theme } from './colors.js';
import { PERSPECTIVE_FOV_DEGREES } from './grid.js';

const DARK_GAIN = 1.25;
const LIGHT_GAIN = 0.6;

const VERTEX = `
uniform mat3 uTurn;
uniform mat4 uProjection;
uniform float uRatio;
uniform float uGain;
in float mag;
in vec3 tint;
out float vCore;
out vec4 vColor;
void main() {
  vec4 c = uProjection * vec4(uTurn * position, 0.0);
  if (c.w <= 1e-6) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float s = clamp(3.3 - 0.42 * mag, 1.25, 4.6);
  gl_PointSize = (s + 1.5) * uRatio;
  vCore = s / (s + 1.5);
  vColor = vec4(tint, clamp(1.0 - 0.125 * mag, 0.16, 1.0) * uGain);
  gl_Position = vec4(c.xy, 0.999 * c.w, c.w);
}
`;

const FRAGMENT = `
in float vCore;
in vec4 vColor;
out vec4 color;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0 / vCore;
  color = vec4(vColor.rgb * vColor.a * exp(-2.2 * r * r), 1.0);
}
`;

export function bvTint(bv: number): [number, number, number] {
  const b = Math.max(-0.4, Math.min(2.0, bv));
  const t = 4600 * (1 / (0.92 * b + 1.7) + 1 / (0.92 * b + 0.62));
  const x = t / 100;
  const r = x <= 66 ? 255 : 329.7 * Math.pow(x - 60, -0.1332);
  const g = x <= 66 ? 99.47 * Math.log(x) - 161.1 : 288.1 * Math.pow(x - 60, -0.0755);
  const bl = x >= 66 ? 255 : x <= 19 ? 0 : 138.5 * Math.log(x - 10) - 305.0;
  const c = (v: number) => Math.max(0, Math.min(255, v)) / 255;
  const w = 0.55;
  return [w + (1 - w) * c(r), w + (1 - w) * c(g), w + (1 - w) * c(bl)];
}

export const lightBackground = (theme: Theme): boolean => {
  const [r, g, b] = hexRgb(theme.background);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
};

export function starProjection(camera: THREE.Camera, out: THREE.Matrix4): THREE.Matrix4 {
  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera === true) return out.copy(camera.projectionMatrix);
  const o = camera as THREE.OrthographicCamera;
  const aspect = (o.right - o.left) / Math.max(1e-12, o.top - o.bottom);
  const f = 1 / Math.tan(THREE.MathUtils.degToRad(PERSPECTIVE_FOV_DEGREES) / 2);
  return out.set(f / Math.abs(aspect), 0, 0, 0, 0, f, 0, 0, 0, 0, -1, 0, 0, 0, -1, 0);
}

export class StarsDraw {
  readonly key: string;
  readonly group = new THREE.Group();
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly u: { uTurn: { value: THREE.Matrix3 }; uProjection: { value: THREE.Matrix4 }; uRatio: { value: number }; uGain: { value: number } };
  private readonly axes = new THREE.Matrix3();
  private readonly look = new THREE.Matrix3();
  private readonly gain: number;
  private clock: { key: string; tc: TrajectoryClock } | null = null;

  constructor(layer: StarsLayer, data: DataStore, theme: Theme, key: string) {
    this.key = key;
    const rows = starRows(layer, data);
    const n = rows.length / STAR_COLUMNS;
    const position = new Float32Array(3 * n);
    const mag = new Float32Array(n);
    const tint = new Float32Array(3 * n);
    const light = lightBackground(theme);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [rows[STAR_COLUMNS * i]!, rows[STAR_COLUMNS * i + 1]!, rows[STAR_COLUMNS * i + 2]!];
      const r = Math.hypot(x, y, z);
      position.set([x / r, y / r, z / r], 3 * i);
      mag[i] = rows[STAR_COLUMNS * i + 3]!;
      tint.set(light ? [1, 1, 1] : bvTint(rows[STAR_COLUMNS * i + 4]!), 3 * i);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('mag', new THREE.BufferAttribute(mag, 1));
    geometry.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
    this.gain = light ? LIGHT_GAIN : DARK_GAIN;
    this.u = { uTurn: { value: new THREE.Matrix3() }, uProjection: { value: new THREE.Matrix4() }, uRatio: { value: 1 }, uGain: { value: this.gain } };
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.u,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      premultipliedAlpha: true,
      blending: light ? THREE.SubtractiveBlending : THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.onBeforeRender = (renderer, _scene, camera) => this.aim(renderer, camera);
    this.group.add(this.points);
  }

  private aim(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    this.look.setFromMatrix4(camera.matrixWorldInverse);
    this.u.uTurn.value.multiplyMatrices(this.look, this.axes);
    starProjection(camera, this.u.uProjection.value);
    this.u.uRatio.value = renderer.getPixelRatio();
  }

  update(env: LayerEnv, layer: StarsLayer, reference: Reference): boolean {
    let tc: TrajectoryClock | undefined;
    if (reference !== null && layer.frame !== env.display) {
      const key = `${reference.set.id}\0${reference.trajectory}\0${env.channel}`;
      if (this.clock?.key !== key) this.clock = { key, tc: new TrajectoryClock(reference.set, reference.trajectory, env.channel) };
      tc = this.clock.tc;
    }
    const axes = starAxes(env, layer, reference, tc);
    const gain = this.gain * opacityAt(layer.opacity, timeAt(env.clock, env.q));
    const shown = axes !== null && gain > 0;
    let changed = shown !== this.points.visible || gain !== this.u.uGain.value;
    this.points.visible = shown;
    this.u.uGain.value = gain;
    if (axes !== null) {
      const before = this.axes.elements.slice();
      const [x, y, z] = axes;
      this.axes.set(x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]);
      changed ||= this.axes.elements.some((v, i) => v !== before[i]);
    }
    return changed;
  }

  extend(): void {}

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
