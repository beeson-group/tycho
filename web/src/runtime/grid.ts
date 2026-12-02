/**
 * The grid plane of a 3d camera, drawn as one quad over the whole view. For each fragment, the ray from the camera is
 * intersected with the plane, and the lines of the grid are drawn at this point from the screen-space derivatives of
 * its coordinates, one device pixel wide. The plane is thus drawn without an edge. It runs to the horizon under a
 * perspective camera and covers the view under an orthographic one. Lines fade out where their cells shrink to a few
 * pixels, which hides moiré toward the horizon, and the plane fades out with the distance from the camera.
 *
 * The ray is taken relative to the camera. The coordinates of the camera in the plane are passed modulo a period, a
 * power of 10 times the step that is about 100 times the distance at which the camera looks, so that the coordinates
 * in the shader stay small far from the origin, e.g. near the Moon in a scene in km. The step divides the period,
 * hence the lines fall where they would without it.
 */
import * as THREE from 'three';
import type { Rgb } from './colors.js';

const VERTEX = /* glsl */ `
uniform mat4 uInverse;
uniform bool uPerspective;
uniform vec3 uForward;
out vec3 vNear;
out vec3 vDirection;
// the far plane is not unprojected, since its depth is lost in single precision when the far plane is many times farther than the near one
void main() {
  vec4 n = uInverse * vec4(position.xy, -1.0, 1.0);
  vNear = n.xyz / n.w;
  vDirection = uPerspective ? vNear : uForward;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uNormal;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uLevel;
uniform vec2 uCam;
uniform vec2 uOrigin;
uniform vec2 uScale;
uniform float uStep;
uniform float uFade;
uniform vec3 uColor;
uniform vec3 uZero;
uniform float uOpacity;
in vec3 vNear;
in vec3 vDirection;
out vec4 color;

// the coverage of the lines at integer values of q, where dq is the change of q across one pixel.
// lines whose cells are narrower than a few pixels fade out
float lines(vec2 q, vec2 dq) {
  vec2 g = abs(fract(q - 0.5) - 0.5) / dq;
  vec2 c = clamp(1.0 - g, 0.0, 1.0) * smoothstep(2.0, 6.0, 1.0 / dq);
  return max(c.x, c.y);
}

void main() {
  vec3 d = vDirection;
  float t = (uLevel - dot(vNear, uNormal)) / dot(d, uNormal);
  vec3 r = vNear + t * d;
  vec2 p = vec2(dot(r, uRight) / uScale.x, dot(r, uUp) / uScale.y) + uCam;
  vec2 dp = fwidth(p);
  float a = lines(p / uStep, dp / uStep);
  vec2 z = clamp(1.0 - abs(p + uOrigin) / dp, 0.0, 1.0);
  float zero = max(z.x, z.y);
  float fade = uFade > 0.0 ? 1.0 - smoothstep(0.25 * uFade, uFade, length(r)) : 1.0;
  float alpha = max(a, zero) * fade * uOpacity;
  // a ray that meets the plane behind the camera, or runs along it, is not drawn
  if (!(t > 0.0)) alpha = 0.0;
  color = vec4(mix(uColor, uZero, zero), alpha);
}`;

export class GridPlane {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** The point about which the camera turns, in world units. The distance of the fade is a multiple of the camera's distance to it. */
  readonly target = new THREE.Vector3();
  private readonly u: Record<string, THREE.IUniform>;
  private readonly right = new THREE.Vector3(1, 0, 0);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly normal = new THREE.Vector3(0, 0, 1);
  private depth = 0;
  private step = 1;
  private readonly rotation = new THREE.Matrix4();

  constructor(color: Rgb, zero: Rgb) {
    this.u = {
      uInverse: { value: new THREE.Matrix4() },
      uPerspective: { value: true },
      uForward: { value: new THREE.Vector3() },
      uNormal: { value: this.normal },
      uRight: { value: this.right },
      uUp: { value: this.up },
      uLevel: { value: 0 },
      uCam: { value: new THREE.Vector2() },
      uOrigin: { value: new THREE.Vector2() },
      uScale: { value: new THREE.Vector2(1, 1) },
      uStep: { value: 1 },
      uFade: { value: 0 },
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

  /**
   * Places the plane. The unit vectors `right` and `up` span it, and it lies at `depth` along the axis `normal`, in data
   * units. The lines are `step` data units apart, and `stretch` is the scale of the panel's scenes.
   */
  place(right: THREE.Vector3, up: THREE.Vector3, normal: THREE.Vector3, depth: number, step: number, stretch: THREE.Vector3): void {
    this.right.copy(right);
    this.up.copy(up);
    this.normal.copy(normal);
    this.depth = depth * Math.abs(normal.dot(stretch));
    this.step = step;
    this.u.uStep!.value = step;
    (this.u.uScale!.value as THREE.Vector2).set(Math.abs(right.dot(stretch)), Math.abs(up.dot(stretch)));
  }

  private aim(camera: THREE.Camera): void {
    const cam = camera.position;
    const scale = this.u.uScale!.value as THREE.Vector2;
    this.rotation.copy(camera.matrixWorldInverse).setPosition(0, 0, 0);
    (this.u.uInverse!.value as THREE.Matrix4).multiplyMatrices(camera.projectionMatrix, this.rotation).invert();
    this.u.uLevel!.value = this.depth - cam.dot(this.normal);
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    this.u.uPerspective!.value = perspective;
    camera.getWorldDirection(this.u.uForward!.value as THREE.Vector3);
    const ortho = camera as THREE.OrthographicCamera;
    // the distance at which the camera looks, or the width of the view of an orthographic camera, in world units
    const reach = perspective ? cam.distanceTo(this.target) : (ortho.right - ortho.left) / ortho.zoom;
    const period = this.step * 10 ** Math.max(0, Math.ceil(Math.log10((100 * reach) / Math.min(scale.x, scale.y) / this.step)));
    const x = cam.dot(this.right) / scale.x;
    const y = cam.dot(this.up) / scale.y;
    const origin = (this.u.uOrigin!.value as THREE.Vector2).set(Math.floor(x / period) * period, Math.floor(y / period) * period);
    (this.u.uCam!.value as THREE.Vector2).set(x - origin.x, y - origin.y);
    this.u.uFade!.value = perspective ? 8 * Math.max(reach, 1e-30) : 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
