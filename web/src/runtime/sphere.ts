import * as THREE from 'three';

const VERTEX = `varying vec3 vLocal;
varying vec2 vUv;
void main() {
  vLocal = position;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SPHERE_FRAGMENT = `uniform sampler2D map;
uniform float textured;
uniform vec3 color;
uniform vec3 eye;
uniform vec3 sun;
uniform float lit;
uniform float alpha;
varying vec3 vLocal;
varying vec2 vUv;
void main() {
  vec3 c = textured > 0.5 ? texture2D(map, vUv).rgb : color;
  vec3 n = normalize(vLocal);
  float light = lit > 0.5 ? 0.15 + 0.85 * max(dot(n, sun), 0.0) : 0.35 + 0.65 * max(dot(n, eye), 0.0);
  gl_FragColor = vec4(c * light, alpha);
}`;

const RINGS_FRAGMENT = `uniform sampler2D map;
uniform float inner;
uniform float outer;
uniform float alpha;
uniform float opaquePart;
varying vec3 vLocal;
void main() {
  vec4 t = texture2D(map, vec2(clamp((length(vLocal.xy) - inner) / (outer - inner), 0.0, 1.0), 0.5));
  if (opaquePart > 0.5 ? t.a < 0.5 : t.a >= 0.5 || t.a < 0.004) discard;
  gl_FragColor = vec4(t.rgb, t.a * alpha);
}`;

const geometries = new Map<number, THREE.BufferGeometry>();

export function sphereSegments(screenRadius: number): number {
  return screenRadius < 24 ? 16 : screenRadius < 96 ? 32 : screenRadius < 384 ? 64 : 128;
}

function sphereGeometry(segments: number): THREE.BufferGeometry {
  let g = geometries.get(segments);
  if (g === undefined) {
    g = new THREE.SphereGeometry(1, segments, segments / 2).rotateX(Math.PI / 2);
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

const decodes = new WeakMap<Uint8Array, Promise<THREE.Texture>>();
const decoded = new WeakMap<Uint8Array, THREE.Texture>();

export function decodedMap(bytes: Uint8Array): THREE.Texture | null {
  return decoded.get(bytes) ?? null;
}

export function mapTexture(bytes: Uint8Array, kind: 'surface' | 'rings'): Promise<THREE.Texture> {
  let t = decodes.get(bytes);
  if (t === undefined) {
    t = (async () => {
      const type = bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x52 ? 'image/webp' : 'image/png';
      const notShared = bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
      const bitmap = await createImageBitmap(new Blob([notShared], { type }), { imageOrientation: 'flipY' });
      const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement);
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.wrapS = kind === 'surface' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      texture.anisotropy = kind === 'surface' ? 4 : 1;
      texture.flipY = false;
      texture.colorSpace = THREE.NoColorSpace;
      texture.needsUpdate = true;
      decoded.set(bytes, texture);
      return texture;
    })();
    decodes.set(bytes, t);
  }
  return t;
}

export interface RingsShape {
  inner: number;
  outer: number;
}

export class BodySphere {
  readonly sphere: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly rings: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[];
  private readonly uniforms: Record<'map' | 'textured' | 'color' | 'eye' | 'sun' | 'lit' | 'alpha', THREE.IUniform>;
  private readonly ringUniforms: Record<'map' | 'inner' | 'outer' | 'alpha', THREE.IUniform> | null;
  private readonly matrix = new THREE.Matrix4();
  private readonly inverse = new THREE.Matrix3();

  constructor(color: THREE.Color, rings: RingsShape | null) {
    this.uniforms = {
      map: { value: null },
      textured: { value: 0 },
      color: { value: color },
      eye: { value: new THREE.Vector3(0, 0, 1) },
      sun: { value: new THREE.Vector3(0, 0, 1) },
      lit: { value: 0 },
      alpha: { value: 1 },
    };
    this.sphere = new THREE.Mesh(
      sphereGeometry(16),
      new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: SPHERE_FRAGMENT, uniforms: this.uniforms }),
    );
    this.sphere.matrixAutoUpdate = false;
    this.sphere.visible = false;
    this.rings = [];
    this.ringUniforms = null;
    if (rings === null) return;
    this.ringUniforms = { map: { value: null }, inner: { value: rings.inner }, outer: { value: rings.outer }, alpha: { value: 1 } };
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

  setMap(texture: THREE.Texture): void {
    this.uniforms.map.value = texture;
    this.uniforms.textured.value = 1;
  }

  setRingsMap(texture: THREE.Texture): void {
    if (this.ringUniforms !== null) this.ringUniforms.map.value = texture;
  }

  hide(): void {
    for (const o of this.objects) o.visible = false;
  }

  show(
    linear: THREE.Matrix4,
    at: THREE.Vector3,
    stretch: THREE.Vector3,
    toViewer: THREE.Vector3,
    screenRadius: number,
    alpha: number,
    sun: Readonly<[number, number, number]> | null = null,
  ): void {
    this.matrix
      .copy(linear)
      .premultiply(new THREE.Matrix4().makeScale(1 / stretch.x, 1 / stretch.y, 1 / stretch.z))
      .setPosition(at);
    this.inverse.setFromMatrix4(linear).invert();
    this.uniforms.eye.value.copy(toViewer).applyMatrix3(this.inverse).normalize();
    this.uniforms.lit.value = sun === null ? 0 : 1;
    if (sun !== null) this.uniforms.sun.value.set(sun[0], sun[1], sun[2]).applyMatrix3(this.inverse).normalize();
    this.uniforms.alpha.value = alpha;
    const fading = alpha < 1;
    const s = this.sphere;
    s.geometry = sphereGeometry(sphereSegments(screenRadius));
    s.material.transparent = fading;
    s.material.depthWrite = !fading;
    for (const o of this.objects) {
      o.matrix.copy(this.matrix);
      o.matrixWorldNeedsUpdate = true;
    }
    s.visible = true;
    if (this.ringUniforms === null) return;
    this.ringUniforms.alpha.value = alpha;
    const shown = this.ringUniforms.map.value !== null;
    const [opaque, faint] = this.rings as [THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>];
    opaque.material.transparent = fading;
    opaque.material.depthWrite = !fading;
    opaque.visible = shown;
    faint.visible = shown;
  }

  dispose(): void {
    this.sphere.material.dispose();
    this.rings[0]?.geometry.dispose();
    for (const r of this.rings) r.material.dispose();
  }
}
