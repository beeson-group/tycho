import * as THREE from 'three';

export const GLOW_FULL_WITHIN_RADII = 215.03;
export const GLOW_FALLOFF = 0.4;
export const GLOW_CORE_FULL_BELOW = 16;
export const GLOW_CORE_GONE_ABOVE = 48;
const HALO = 0.85;
const HALO_POWER = 1.7;
const WIDE = 0.18;
const WIDE_LENGTH_RADII = 6;
const FAINTEST = 1 / 255;

export interface DiscOnScreen {
  x: number;
  y: number;
  radius: number;
  depth: number;
}

export interface SphereSeen {
  center: readonly [number, number, number];
  radius: number;
  focal: number;
}

export interface LightOnScreen extends DiscOnScreen {
  sphere: SphereSeen | null;
}

export function sphereOutline(
  center: readonly [number, number, number],
  radius: number,
  focal: number,
): { x: number; y: number; along: [number, number]; long: number; short: number } | null {
  const away = Math.hypot(...center);
  const beside = Math.hypot(center[0], center[1]);
  const sin = radius / away;
  const cos = -center[2] / away;
  const cone = cos * cos - sin * sin;
  if (!(sin > 0 && sin < 1 && cos > 0 && cone > 0)) return null;
  const along: [number, number] = beside > 0 ? [center[0] / beside, center[1] / beside] : [1, 0];
  const at = (focal * (beside / away) * cos) / cone;
  return { x: at * along[0], y: at * along[1], along, long: (focal * sin * Math.sqrt(1 - sin * sin)) / cone, short: (focal * sin) / Math.sqrt(cone) };
}

export function lightGlowStrength(radius: number, halfHeight: number, fovDegrees: number): number {
  const radiiAway = halfHeight / (radius * Math.tan((fovDegrees * Math.PI) / 360));
  return Math.min(1, (GLOW_FULL_WITHIN_RADII / radiiAway) ** GLOW_FALLOFF);
}

const leftBy = (body: number, light: number, apart: number): number =>
  1 - Math.min(1, (body / light) ** 2) * Math.min(1, Math.max(0, (body + light - apart) / (2 * Math.min(body, light))));

const toSurface = (away: number, radius: number, offCenter: number): number =>
  away * Math.cos(offCenter) - Math.sqrt(Math.max(0, radius ** 2 - (away * Math.sin(offCenter)) ** 2));

export function lightSeen(light: DiscOnScreen & { sphere?: SphereSeen | null }, body: DiscOnScreen & { sphere?: SphereSeen | null }): number {
  if (light.sphere != null && body.sphere != null) {
    const [l, b] = [light.sphere.center, body.sphere.center];
    const [toLight, toBody] = [Math.hypot(...l), Math.hypot(...b)];
    const between = Math.acos(Math.min(1, Math.max(-1, (l[0] * b[0] + l[1] * b[1] + l[2] * b[2]) / (toLight * toBody))));
    const [wide, narrow] = [Math.asin(body.sphere.radius / toBody), Math.asin(light.sphere.radius / toLight)];
    if (between >= wide + narrow) return 1;
    const offLight = (Math.max(0, between - wide) + Math.min(narrow, between)) / 2;
    if (toSurface(toBody, body.sphere.radius, between - offLight) >= toSurface(toLight, light.sphere.radius, offLight)) return 1;
    return leftBy(wide, narrow, between);
  }
  if (body.depth >= light.depth || body.radius <= 0) return 1;
  if (light.radius <= 0) return Math.hypot(body.x - light.x, body.y - light.y) < body.radius ? 0 : 1;
  return leftBy(body.radius, light.radius, Math.hypot(body.x - light.x, body.y - light.y));
}

export function lightGlowCore(radius: number): number {
  const t = Math.min(1, Math.max(0, (radius - GLOW_CORE_FULL_BELOW) / (GLOW_CORE_GONE_ABOVE - GLOW_CORE_FULL_BELOW)));
  return 1 - t * t * (3 - 2 * t);
}

export function lightGlowReach(radius: number, least: number, strength: number): number {
  const r = Math.max(radius, least);
  const halo = ((HALO * strength) / FAINTEST) ** (1 / HALO_POWER);
  const wide = 1 + WIDE_LENGTH_RADII * Math.log(Math.max(1, (WIDE * strength) / FAINTEST));
  return r * Math.max(1, halo, wide) + 1;
}

const VERTEX = `
uniform vec2 uHalf;
varying vec2 vAt;
void main() {
  vAt = position.xy;
  gl_Position = vec4(position.xy / uHalf, 0.0, 1.0);
}
`;

const FRAGMENT = `
uniform vec2 uLight;
uniform vec3 uToward;
uniform float uFocal;
uniform float uPerTangent;
uniform float uRadius;
uniform float uLeast;
uniform float uStrength;
uniform float uSeen;
uniform float uCore;
uniform float uReach;
varying vec2 vAt;
void main() {
  vec3 sight = normalize(vec3(vAt, -uFocal));
  float along = dot(sight, uToward);
  float d = uPerTangent > 0.0 ? (along > 0.0 ? uPerTangent * length(cross(sight, uToward)) / along : 2.0 * uReach) : length(vAt - uLight);
  float r = max(uRadius, uLeast);
  float pixels = (d - r) / (uPerTangent > 0.0 ? max(length(vec2(dFdx(d), dFdy(d))), 1e-6) : 1.0);
  float core = uCore * (1.0 - smoothstep(-0.5, 1.0, pixels)) * step(d, uReach);
  float rim = smoothstep(-1.5, 0.0, pixels);
  float halo = ${HALO} * pow(r / max(d, r), ${HALO_POWER});
  float wide = ${WIDE} * exp(-max(d - r, 0.0) / (${WIDE_LENGTH_RADII.toFixed(1)} * r));
  float fade = 1.0 - smoothstep(0.5 * uReach, uReach, d);
  vec3 glow = uStrength * fade * rim * (halo * vec3(1.0, 0.78, 0.5) + wide * vec3(1.0, 0.6, 0.3));
  gl_FragColor = uSeen * vec4(max(core * vec3(1.0, 0.93, 0.78), glow), max(core, min(glow.r, 1.0)));
}
`;

export class LightGlow {
  readonly scene = new THREE.Scene();
  private readonly positions = new Float32Array(18);
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: {
          uHalf: { value: new THREE.Vector2(1, 1) },
          uLight: { value: new THREE.Vector2() },
          uToward: { value: new THREE.Vector3(0, 0, -1) },
          uFocal: { value: 1 },
          uPerTangent: { value: 0 },
          uRadius: { value: 0 },
          uLeast: { value: 0 },
          uStrength: { value: 0 },
          uSeen: { value: 1 },
          uCore: { value: 1 },
          uReach: { value: 1 },
        },
        transparent: true,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  set(width: number, height: number, light: LightOnScreen, least: number, strength: number, seen: number): boolean {
    const reach = lightGlowReach(light.radius, least, strength);
    const sphere = light.radius > least ? light.sphere : null;
    const away = sphere === null ? 0 : Math.hypot(...sphere.center);
    const perTangent = sphere === null ? 0 : (light.radius * Math.sqrt(away * away - sphere.radius * sphere.radius)) / sphere.radius;
    let [x0, x1, y0, y1] = [light.x - reach, light.x + reach, light.y - reach, light.y + reach];
    if (sphere !== null) {
      const far = sphereOutline(sphere.center, (away * reach) / Math.hypot(reach, perTangent), sphere.focal);
      [x0, x1, y0, y1] =
        far === null ? [-width / 2, width / 2, -height / 2, height / 2] : [far.x - far.long, far.x + far.long, far.y - far.long, far.y + far.long];
    }
    if (seen <= 0 || x0 > width / 2 || x1 < -width / 2 || y0 > height / 2 || y1 < -height / 2) return false;
    const u = this.mesh.material.uniforms;
    (u.uHalf!.value as THREE.Vector2).set(width / 2, height / 2);
    (u.uLight!.value as THREE.Vector2).set(light.x, light.y);
    if (sphere !== null) (u.uToward!.value as THREE.Vector3).set(...sphere.center).divideScalar(away);
    u.uFocal!.value = sphere === null ? 1 : sphere.focal;
    u.uPerTangent!.value = perTangent;
    u.uRadius!.value = light.radius;
    u.uLeast!.value = least;
    u.uStrength!.value = strength;
    u.uSeen!.value = seen;
    u.uCore!.value = lightGlowCore(light.radius);
    u.uReach!.value = reach;
    this.positions.set([x0, y0, 0, x1, y0, 0, x0, y1, 0, x0, y1, 0, x1, y0, 0, x1, y1, 0]);
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    return true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
