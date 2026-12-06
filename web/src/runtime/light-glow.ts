import * as THREE from 'three';

export const GLOW_FULL_WITHIN_RADII = 215.03;
export const GLOW_FALLOFF = 0.8;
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

export function lightGlowStrength(radius: number, halfHeight: number, fovDegrees: number): number {
  const radiiAway = halfHeight / (radius * Math.tan((fovDegrees * Math.PI) / 360));
  return Math.min(1, (GLOW_FULL_WITHIN_RADII / radiiAway) ** GLOW_FALLOFF);
}

export function lightSeen(light: DiscOnScreen, body: DiscOnScreen): number {
  if (body.depth >= light.depth || body.radius <= 0) return 1;
  if (light.radius <= 0) return Math.hypot(body.x - light.x, body.y - light.y) < body.radius ? 0 : 1;
  const overlap = (body.radius + light.radius - Math.hypot(body.x - light.x, body.y - light.y)) / (2 * Math.min(body.radius, light.radius));
  return 1 - Math.min(1, (body.radius / light.radius) ** 2) * Math.min(1, Math.max(0, overlap));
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
uniform float uRadius;
uniform float uLeast;
uniform float uStrength;
uniform float uSeen;
uniform float uCore;
uniform float uReach;
varying vec2 vAt;
void main() {
  float d = length(vAt - uLight);
  float r = max(uRadius, uLeast);
  float core = uCore * (1.0 - smoothstep(r - 0.5, r + 1.0, d));
  float rim = smoothstep(r - 1.5, r, d);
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

  set(width: number, height: number, light: DiscOnScreen, least: number, strength: number, seen: number): boolean {
    const reach = lightGlowReach(light.radius, least, strength);
    if (seen <= 0 || Math.abs(light.x) - reach > width / 2 || Math.abs(light.y) - reach > height / 2) return false;
    const u = this.mesh.material.uniforms;
    (u.uHalf!.value as THREE.Vector2).set(width / 2, height / 2);
    (u.uLight!.value as THREE.Vector2).set(light.x, light.y);
    u.uRadius!.value = light.radius;
    u.uLeast!.value = least;
    u.uStrength!.value = strength;
    u.uSeen!.value = seen;
    u.uCore!.value = lightGlowCore(light.radius);
    u.uReach!.value = reach;
    const [x0, x1, y0, y1] = [light.x - reach, light.x + reach, light.y - reach, light.y + reach];
    this.positions.set([x0, y0, 0, x1, y0, 0, x0, y1, 0, x0, y1, 0, x1, y0, 0, x1, y1, 0]);
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    return true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
