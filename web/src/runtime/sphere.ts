import * as THREE from 'three';

const VERTEX = `varying vec3 vLocal;
varying vec2 vUv;
void main() {
  vLocal = position;
  vUv = uv;
  gl_Position = projectionMatrix * (modelViewMatrix * vec4(position, 1.0));
}`;

const SPHERE_VERTEX = `uniform vec4 viewer;
varying vec3 vLocal;
varying vec3 vRay;
varying vec2 vUv;
void main() {
  vLocal = position;
  vRay = position * viewer.w - viewer.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * (modelViewMatrix * vec4(position, 1.0));
}`;

const NIGHT = '0.15';
const RING_BACK_FACE = 0.4;

const SPHERE_FRAGMENT = `uniform sampler2D map;
uniform sampler2D ringsMap;
uniform float ringsShadow;
uniform float inner;
uniform float outer;
uniform float textured;
uniform vec3 color;
uniform vec3 eye;
uniform vec3 sun;
uniform float lit;
uniform float emits;
uniform float alpha;
uniform vec4 viewer;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
varying vec3 vLocal;
varying vec3 vRay;
varying vec2 vUv;
void main() {
  vec3 d = normalize(vRay);
  vec3 closest = vLocal - dot(vLocal, d) * d;
  float miss = dot(closest, closest);
  if (miss > 1.0) discard;
  float depth = sqrt(1.0 - miss);
  if (viewer.w > 0.5 && dot(vLocal, d) + depth >= length(vRay)) discard;
  vec3 n = closest - depth * d;
  vec4 clip = projectionMatrix * (modelViewMatrix * vec4(n, 1.0));
  gl_FragDepth = clamp(0.5 + 0.5 * clip.z / clip.w, 0.0, 1.0);
  vec2 uv = vec2(fract(atan(-n.y, -n.x) / 6.283185307179586), 1.0 - acos(clamp(n.z, -1.0, 1.0)) / 3.141592653589793);
  vec3 c = mix(color, textureGrad(map, uv, dFdx(vUv), dFdy(vUv)).rgb, textured);
  float facing = max(dot(n, eye), 0.0);
  c *= mix(1.0, 0.9 + 0.2 * facing, emits);
  float day = max(dot(n, sun), 0.0);
  float t = -n.z * sun.z / max(sun.z * sun.z, 1e-12);
  float r = length(n.xy + t * sun.xy);
  float a = texture2D(ringsMap, vec2(clamp((r - inner) / (outer - inner), 0.0, 1.0), 0.5)).a;
  day *= 1.0 - ringsShadow * step(0.0, t) * step(inner, r) * step(r, outer) * a;
  float light = lit > 0.5 ? ${NIGHT} + (1.0 - ${NIGHT}) * day : mix(0.35 + 0.65 * facing, 1.0, emits);
  gl_FragColor = vec4(c * light, alpha);
}`;

const RINGS_FRAGMENT = `uniform sampler2D map;
uniform float inner;
uniform float outer;
uniform float alpha;
uniform float opaquePart;
uniform vec3 sun;
uniform float lit;
varying vec3 vLocal;
void main() {
  vec4 t = texture2D(map, vec2(clamp((length(vLocal.xy) - inner) / (outer - inner), 0.0, 1.0), 0.5));
  if (opaquePart > 0.5 ? t.a < 0.5 : t.a >= 0.5 || t.a < 0.004) discard;
  float axis = length(vLocal - dot(vLocal, sun) * sun);
  float edge = max(0.5 * fwidth(axis), 1e-6);
  float shadow = (1.0 - smoothstep(1.0 - edge, 1.0 + edge, axis)) * step(dot(vLocal, sun), 0.0);
  float face = (sun.z > 0.0) == gl_FrontFacing ? 1.0 : ${RING_BACK_FACE};
  float light = lit > 0.5 ? mix(1.0, ${NIGHT}, shadow) * face : 1.0;
  gl_FragColor = vec4(t.rgb * light, t.a * alpha);
}`;

const geometries = new Map<number, THREE.BufferGeometry>();

export function sphereSegments(screenRadius: number): number {
  return screenRadius < 24 ? 16 : screenRadius < 96 ? 32 : screenRadius < 384 ? 64 : screenRadius < 1536 ? 128 : 256;
}

function sphereGeometry(segments: number): THREE.BufferGeometry {
  let g = geometries.get(segments);
  if (g === undefined) {
    const outside = 1 / Math.cos(Math.PI / segments) ** 2;
    g = new THREE.SphereGeometry(outside, segments, segments / 2).rotateX(Math.PI / 2);
    g.computeBoundingSphere();
    geometries.set(segments, g);
  }
  return g;
}

export function dotFade(size: number, screenRadius: number): number | null {
  if (2 * screenRadius < size) return null;
  return Math.min(1, (2 * screenRadius - size) / Math.max(1e-9, size));
}

export function portraitBasis(longitude: number, latitude: number): THREE.Matrix4 {
  const [cl, sl, cp, sp] = [Math.cos(longitude), Math.sin(longitude), Math.cos(latitude), Math.sin(latitude)];
  return new THREE.Matrix4().makeBasis(new THREE.Vector3(-sl, cl, 0), new THREE.Vector3(-sp * cl, -sp * sl, cp), new THREE.Vector3(cp * cl, cp * sl, sp));
}

export const MAP_FADE_MS = 250;
export const MAP_GRACE_MS = 10000;
export const PHONE_MAP_WIDTH = 4096;

export function imageSize(b: Uint8Array): [number, number] | null {
  const be = (i: number, n: number) => b.subarray(i, i + n).reduce((v, x) => 256 * v + x, 0);
  const le = (i: number, n: number) => b.subarray(i, i + n).reduceRight((v, x) => 256 * v + x, 0);
  if (be(0, 4) === 0x89504e47) return [be(16, 4), be(20, 4)];
  if (be(0, 2) === 0xffd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1]!;
      if (m === 0xff) i++;
      else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [be(i + 7, 2), be(i + 5, 2)];
      else i += 2 + be(i + 2, 2);
    }
    return null;
  }
  if (be(0, 4) !== 0x52494646 || be(8, 4) !== 0x57454250) return null;
  const chunk = String.fromCharCode(...b.subarray(12, 16));
  if (chunk === 'VP8 ') return [le(26, 2) & 0x3fff, le(28, 2) & 0x3fff];
  if (chunk === 'VP8L') return [(le(21, 4) & 0x3fff) + 1, ((le(21, 4) >>> 14) & 0x3fff) + 1];
  if (chunk === 'VP8X') return [le(24, 3) + 1, le(27, 3) + 1];
  return null;
}

function scaledTo(w: number, h: number, limit: number): [number, number] {
  const s = Math.min(1, limit / Math.max(w, h));
  return [Math.max(1, Math.floor(w * s)), Math.max(1, Math.floor(h * s))];
}

async function shrinkOnCanvas(bitmap: ImageBitmap, limit: number): Promise<ImageBitmap> {
  const [w, h] = scaledTo(bitmap.width, bitmap.height, limit);
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  (canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D).drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return createImageBitmap(canvas);
}

export const imageType = (bytes: Uint8Array): string => (bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x52 ? 'image/webp' : 'image/png');

export function imageBlob(bytes: Uint8Array): Blob {
  const notShared = bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
  return new Blob([notShared], { type: imageType(bytes) });
}

export async function decodeMap(bytes: Uint8Array, limit: number): Promise<ImageBitmap> {
  const blob = imageBlob(bytes);
  const size = imageSize(bytes);
  const flip: ImageBitmapOptions = { imageOrientation: 'flipY' };
  const fits = size === null || Math.max(...size) <= limit;
  const [resizeWidth, resizeHeight] = fits ? [0, 0] : scaledTo(size[0], size[1], limit);
  const bitmap = await createImageBitmap(blob, fits ? flip : { ...flip, resizeWidth, resizeHeight, resizeQuality: 'high' });
  return Math.max(bitmap.width, bitmap.height) <= limit ? bitmap : shrinkOnCanvas(bitmap, limit);
}

type MapKind = 'surface' | 'rings';

function mapOf(bitmap: ImageBitmap, kind: MapKind): THREE.Texture {
  const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = kind === 'surface' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.anisotropy = kind === 'surface' ? 4 : 1;
  texture.flipY = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function freeMap(texture: THREE.Texture): void {
  texture.dispose();
  (texture.image as ImageBitmap).close();
}

export interface HeldMap {
  readonly bytes: Uint8Array;
  readonly kind: MapKind;
  readonly limit: number;
  users: number;
  texture: THREE.Texture | null;
  decode: Promise<THREE.Texture>;
  timer: ReturnType<typeof setTimeout> | null;
}

const held = new Set<HeldMap>();

export function heldMaps(): number {
  return held.size;
}

export function holdMap(bytes: Uint8Array, kind: MapKind, limit: number): HeldMap {
  let h = [...held].find((m) => m.bytes === bytes && m.kind === kind && m.limit === limit);
  if (h === undefined) {
    const entry: HeldMap = {
      bytes,
      kind,
      limit,
      users: 0,
      texture: null,
      timer: null,
      decode: decodeMap(bytes, limit).then((bitmap) => {
        const texture = mapOf(bitmap, kind);
        if (held.has(entry)) entry.texture = texture;
        else freeMap(texture);
        return texture;
      }),
    };
    entry.decode.catch(() => undefined);
    held.add(entry);
    h = entry;
  }
  h.users++;
  if (h.timer !== null) clearTimeout(h.timer);
  h.timer = null;
  return h;
}

export function releaseMap(h: HeldMap): void {
  if (--h.users > 0) return;
  h.timer = setTimeout(() => {
    held.delete(h);
    if (h.texture !== null) freeMap(h.texture);
  }, MAP_GRACE_MS);
}

export interface RingsShape {
  inner: number;
  outer: number;
}

export class BodySphere {
  readonly sphere: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly rings: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[];
  private readonly uniforms: Record<
    'map' | 'ringsMap' | 'ringsShadow' | 'inner' | 'outer' | 'textured' | 'color' | 'eye' | 'viewer' | 'sun' | 'lit' | 'emits' | 'alpha',
    THREE.IUniform
  >;
  private readonly ringUniforms: Record<'map' | 'inner' | 'outer' | 'alpha' | 'sun' | 'lit', THREE.IUniform> | null;
  readonly reach: number;
  private readonly matrix = new THREE.Matrix4();
  private readonly inverse = new THREE.Matrix3();
  private ringsMix = 1;

  constructor(color: THREE.Color, rings: RingsShape | null) {
    this.reach = Math.max(1, rings?.outer ?? 1);
    this.uniforms = {
      map: { value: null },
      ringsMap: { value: null },
      ringsShadow: { value: 0 },
      inner: { value: rings?.inner ?? 0 },
      outer: { value: rings?.outer ?? 0 },
      textured: { value: 0 },
      color: { value: color },
      eye: { value: new THREE.Vector3(0, 0, 1) },
      viewer: { value: new THREE.Vector4(0, 0, 1, 0) },
      sun: { value: new THREE.Vector3(0, 0, 1) },
      lit: { value: 0 },
      emits: { value: 0 },
      alpha: { value: 1 },
    };
    this.sphere = new THREE.Mesh(
      sphereGeometry(16),
      new THREE.ShaderMaterial({ vertexShader: SPHERE_VERTEX, fragmentShader: SPHERE_FRAGMENT, uniforms: this.uniforms }),
    );
    this.sphere.matrixAutoUpdate = false;
    this.sphere.visible = false;
    this.rings = [];
    this.ringUniforms = null;
    if (rings === null) return;
    this.ringUniforms = {
      map: this.uniforms.ringsMap,
      inner: this.uniforms.inner,
      outer: this.uniforms.outer,
      alpha: { value: 1 },
      sun: this.uniforms.sun,
      lit: this.uniforms.lit,
    };
    const geometry = new THREE.RingGeometry(rings.inner, rings.outer, 128, 1);
    for (const opaquePart of [1, 0]) {
      const m = new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: RINGS_FRAGMENT,
        uniforms: { ...this.ringUniforms, opaquePart: { value: opaquePart } },
        side: THREE.DoubleSide,
        transparent: opaquePart === 0,
        depthWrite: opaquePart === 1,
        blending: opaquePart === 1 ? THREE.CustomBlending : THREE.NormalBlending,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      const mesh = new THREE.Mesh(geometry, m);
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      this.rings.push(mesh);
    }
  }

  get objects(): THREE.Object3D[] {
    return [this.sphere, ...this.rings];
  }

  setMaps(surface: THREE.Texture | null, rings: THREE.Texture | null): void {
    this.uniforms.map.value = surface;
    if (this.ringUniforms !== null) this.ringUniforms.map.value = rings;
  }

  setMix(mix: number): void {
    this.uniforms.textured.value = this.uniforms.map.value === null ? 0 : mix;
    this.ringsMix = mix;
  }

  hide(): void {
    for (const o of this.objects) o.visible = false;
  }

  show(
    linear: THREE.Matrix4,
    at: THREE.Vector3,
    stretch: THREE.Vector3,
    viewer: THREE.Vector4,
    screenRadius: number,
    alpha: number,
    sun: Readonly<[number, number, number]> | null = null,
    emits = false,
  ): void {
    this.matrix
      .copy(linear)
      .premultiply(new THREE.Matrix4().makeScale(1 / stretch.x, 1 / stretch.y, 1 / stretch.z))
      .setPosition(at);
    this.inverse.setFromMatrix4(linear).invert();
    const eye = new THREE.Vector3(viewer.x, viewer.y, viewer.z).applyMatrix3(this.inverse);
    this.uniforms.viewer.value.set(eye.x, eye.y, eye.z, viewer.w);
    this.uniforms.eye.value.copy(eye).normalize();
    this.uniforms.lit.value = sun === null ? 0 : 1;
    this.uniforms.emits.value = emits ? 1 : 0;
    if (sun !== null) this.uniforms.sun.value.set(sun[0], sun[1], sun[2]).applyMatrix3(this.inverse).normalize();
    this.uniforms.alpha.value = alpha;
    const fading = alpha < 1;
    const s = this.sphere;
    s.geometry = sphereGeometry(sphereSegments(screenRadius));
    s.material.side = viewer.w > 0 && eye.length() < (s.geometry.boundingSphere?.radius ?? 1) ? THREE.BackSide : THREE.FrontSide;
    s.material.transparent = fading;
    s.material.depthWrite = !fading;
    for (const o of this.objects) {
      o.matrix.copy(this.matrix);
      o.matrixWorldNeedsUpdate = true;
    }
    s.visible = true;
    if (this.ringUniforms === null) return;
    this.ringUniforms.alpha.value = alpha * this.ringsMix;
    const shown = this.ringUniforms.map.value !== null && this.ringsMix > 0;
    this.uniforms.ringsShadow.value = shown && sun !== null ? this.ringsMix : 0;
    const [opaque, faint] = this.rings as [THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>];
    const ringsFading = fading || this.ringsMix < 1;
    opaque.material.transparent = ringsFading;
    opaque.material.depthWrite = !ringsFading;
    opaque.visible = shown;
    faint.visible = shown;
  }

  hides(point: THREE.Vector3): boolean {
    const s = this.sphere;
    if (!s.visible || s.material.transparent) return false;
    s.updateWorldMatrix(true, false);
    const at = point.clone().applyMatrix4(s.matrixWorld.clone().invert());
    const { x, y, z, w } = this.uniforms.viewer.value as THREE.Vector4;
    const toViewer = new THREE.Vector3(x, y, z).addScaledVector(at, -w);
    const outside = at.lengthSq() - 1;
    if (outside < 0) return true;
    const along = at.dot(toViewer);
    const root = along * along - toViewer.lengthSq() * outside;
    return along < 0 && root > 0 && (w === 0 || -along - Math.sqrt(root) < toViewer.lengthSq());
  }

  dispose(): void {
    this.sphere.material.dispose();
    this.rings[0]?.geometry.dispose();
    for (const r of this.rings) r.material.dispose();
  }
}
