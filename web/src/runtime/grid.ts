import * as THREE from 'three';
import type { Rgb } from './colors.js';

export const LINES_ACROSS = 10;
export const LINE_SPACING_PX = 80;
export const ORTHOGRAPHIC_DISC = { full: 0.25, gone: 0.6 } as const;
export const GRAZING_DEGREES = { gone: 2, full: 10 } as const;

export function grazingFade(sine: number): number {
  const degrees = (Math.asin(Math.min(1, Math.abs(sine))) * 180) / Math.PI;
  const t = Math.min(1, Math.max(0, (degrees - GRAZING_DEGREES.gone) / (GRAZING_DEGREES.full - GRAZING_DEGREES.gone)));
  return t * t * (3 - 2 * t);
}

export function niceStep(range: number, target = 6): number {
  if (!(range > 0) || !Number.isFinite(range)) return 1;
  const raw = range / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const r = raw / mag;
  return (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * mag;
}

export function planeStep(width: number, scale: number, px: number): number {
  return niceStep(width / scale, Math.min(LINES_ACROSS, Math.max(3, px / LINE_SPACING_PX)));
}

const VERTEX = `
uniform mat4 uInverse;
uniform bool uPerspective;
uniform vec3 uForward;
uniform vec3 uQ;
uniform vec3 uOffset;
uniform vec3 uAcross;
uniform vec3 uAlong;
out vec3 vOrigin;
out vec3 vDirection;
void main() {
  vec4 n = uInverse * vec4(position.xy, -1.0, 1.0);
  vOrigin = uPerspective ? -uQ : uOffset + position.x * uAcross + position.y * uAlong;
  vDirection = uPerspective ? n.xyz / n.w : uForward;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAGMENT = `
uniform bool uPerspective;
uniform vec3 uQ;
uniform vec3 uNormal;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uLevel;
uniform vec2 uCam;
uniform vec2 uOrigin;
uniform vec2 uScale;
uniform float uStep;
uniform vec2 uDisc;
uniform vec3 uCenter;
uniform float uGraze;
uniform vec3 uColor;
uniform vec3 uZero;
uniform float uOpacity;
uniform mat4 uClip;
in vec3 vOrigin;
in vec3 vDirection;
out vec4 color;

float lineCoverage(vec2 q, vec2 dq) {
  vec2 g = abs(fract(q - 0.5) - 0.5) / dq;
  vec2 c = clamp(1.0 - g, 0.0, 1.0) * smoothstep(2.0, 6.0, 1.0 / dq);
  return max(c.x, c.y);
}

void main() {
  vec3 d = vDirection;
  float t = (uLevel - dot(vOrigin, uNormal)) / dot(d, uNormal);
  vec3 r = vOrigin + t * d;
  bool hit = uPerspective ? t > 0.0 : abs(dot(d, uNormal)) > 1e-6;
  vec2 p = vec2(dot(r, uRight) / uScale.x, dot(r, uUp) / uScale.y) + uCam;
  vec2 dp = fwidth(p);
  float a = lineCoverage(p / uStep, dp / uStep);
  vec2 z = clamp(1.0 - abs(p + uOrigin) / dp, 0.0, 1.0);
  float zero = max(z.x, z.y);
  float fade = 1.0 - smoothstep(uDisc.x, uDisc.y, length(r - uCenter));
  float alpha = hit ? max(a, zero) * fade * uGraze * uOpacity : 0.0;
  color = vec4(mix(uColor, uZero, zero), alpha);
  vec4 c = uClip * vec4(uQ + r, 1.0);
  gl_FragDepth = hit ? clamp(0.5 + 0.5 * c.z / c.w, 0.0, 1.0) : 1.0;
}`;

export class GridPlane {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly target = new THREE.Vector3();
  across = 0;
  private readonly u: Record<string, THREE.IUniform>;
  private readonly right = new THREE.Vector3(1, 0, 0);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly normal = new THREE.Vector3(0, 0, 1);
  private depth = 0;
  private step = 1;
  private readonly rotation = new THREE.Matrix4();
  private readonly side = new THREE.Vector3();
  private readonly rise = new THREE.Vector3();
  private readonly look = new THREE.Vector3();

  constructor(color: Rgb, zero: Rgb) {
    this.u = {
      uInverse: { value: new THREE.Matrix4() },
      uClip: { value: new THREE.Matrix4() },
      uPerspective: { value: true },
      uForward: { value: new THREE.Vector3() },
      uQ: { value: new THREE.Vector3() },
      uOffset: { value: new THREE.Vector3() },
      uAcross: { value: new THREE.Vector3() },
      uAlong: { value: new THREE.Vector3() },
      uNormal: { value: this.normal },
      uRight: { value: this.right },
      uUp: { value: this.up },
      uLevel: { value: 0 },
      uCam: { value: new THREE.Vector2() },
      uOrigin: { value: new THREE.Vector2() },
      uScale: { value: new THREE.Vector2(1, 1) },
      uStep: { value: 1 },
      uDisc: { value: new THREE.Vector2() },
      uCenter: { value: new THREE.Vector3() },
      uGraze: { value: 1 },
      uColor: { value: new THREE.Vector3(...color) },
      uZero: { value: new THREE.Vector3(...zero) },
      uOpacity: { value: 1 },
    };
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.u,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    this.mesh.frustumCulled = false;
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => this.aim(camera);
  }

  place(right: THREE.Vector3, up: THREE.Vector3, normal: THREE.Vector3, depth: number, stretch: THREE.Vector3): void {
    this.right.copy(right);
    this.up.copy(up);
    this.normal.copy(normal);
    this.depth = depth * Math.abs(normal.dot(stretch));
    (this.u.uScale!.value as THREE.Vector2).set(Math.abs(right.dot(stretch)), Math.abs(up.dot(stretch)));
  }

  private aim(camera: THREE.Camera): void {
    const cam = camera.position;
    const scale = this.u.uScale!.value as THREE.Vector2;
    this.rotation.copy(camera.matrixWorldInverse).setPosition(0, 0, 0);
    const clip = (this.u.uClip!.value as THREE.Matrix4).multiplyMatrices(camera.projectionMatrix, this.rotation);
    (this.u.uInverse!.value as THREE.Matrix4).copy(clip).invert();
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    this.u.uPerspective!.value = perspective;
    const forward = camera.getWorldDirection(this.u.uForward!.value as THREE.Vector3);
    const q = this.u.uQ!.value as THREE.Vector3;
    const height = cam.dot(this.normal) - this.depth;
    const facing = forward.dot(this.normal);
    if (perspective) q.copy(this.normal).multiplyScalar(-height);
    else q.copy(forward).multiplyScalar(Math.abs(facing) > 1e-9 ? -height / facing : 0);
    this.u.uLevel!.value = -height - q.dot(this.normal);
    const ortho = camera as THREE.OrthographicCamera;
    const persp = camera as THREE.PerspectiveCamera;
    const reach = perspective ? cam.distanceTo(this.target) : (ortho.right - ortho.left) / ortho.zoom;
    const width = perspective ? 2 * reach * Math.tan((persp.fov * Math.PI) / 360) * persp.aspect : reach;
    this.step = planeStep(width, Math.min(scale.x, scale.y), this.across);
    this.u.uStep!.value = this.step;
    if (!perspective) {
      this.side.set(1, 0, 0).applyQuaternion(camera.quaternion);
      this.rise.set(0, 1, 0).applyQuaternion(camera.quaternion);
      const z = 2 * ortho.zoom;
      (this.u.uAcross!.value as THREE.Vector3).copy(this.side).multiplyScalar((ortho.right - ortho.left) / z);
      (this.u.uAlong!.value as THREE.Vector3).copy(this.rise).multiplyScalar((ortho.top - ortho.bottom) / z);
      (this.u.uOffset!.value as THREE.Vector3)
        .copy(this.side)
        .multiplyScalar((ortho.right + ortho.left) / z)
        .addScaledVector(this.rise, (ortho.top + ortho.bottom) / z);
    }
    const period = this.step * 10 ** Math.max(0, Math.ceil(Math.log10((100 * reach) / Math.min(scale.x, scale.y) / this.step)));
    const x = (cam.dot(this.right) + q.dot(this.right)) / scale.x;
    const y = (cam.dot(this.up) + q.dot(this.up)) / scale.y;
    const origin = (this.u.uOrigin!.value as THREE.Vector2).set(Math.floor(x / period) * period, Math.floor(y / period) * period);
    (this.u.uCam!.value as THREE.Vector2).set(x - origin.x, y - origin.y);
    const disc = this.u.uDisc!.value as THREE.Vector2;
    const center = this.u.uCenter!.value as THREE.Vector3;
    if (perspective) {
      const fade = 8 * Math.max(reach, 1e-30);
      disc.set(0.25 * fade, fade);
      center.copy(q).negate();
      this.u.uGraze!.value = 1;
    } else {
      const shorter = Math.min(reach, (ortho.top - ortho.bottom) / ortho.zoom);
      disc.set(ORTHOGRAPHIC_DISC.full * shorter, ORTHOGRAPHIC_DISC.gone * shorter);
      this.look.copy(this.target).sub(cam);
      center.copy(forward).multiplyScalar(this.look.dot(forward));
      center.addScaledVector(this.normal, -height - center.dot(this.normal)).sub(q);
      this.u.uGraze!.value = grazingFade(facing);
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
