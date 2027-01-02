import type { Body } from './globe.ts';
import type { Turn } from './turn.ts';

export type Scene = {
  x: number;
  y: number;
  unit: number;
  progress: number;
  eccentricity: number;
  dark: boolean;
  view: { heading: number; tilt: number; near: number };
  center: { x: number; y: number };
  lamp: { x: number; y: number; power: number };
  word: { x: number; y: number; scale: number };
  lift: number;
  earth: number;
  turns: Record<Body, Turn>;
  spun: number;
};
export type Sprite = { x: number; y: number; width: number; height: number; top: number };
export type Halo = { image: HTMLCanvasElement; density: number; sprites: Sprite[] };
export type Orbits = {
  draw(scene: Scene): void;
  moon(image: TexImageSource): void;
  globe(image: TexImageSource): void;
  face(slot: number, side: number, sheet: ImageBitmap, column: number): void;
  halo(halo: Halo): void;
};
type Row = number[];

const SEGMENTS = 128,
  FACE = 768;
const pi = Math.PI,
  tau = 2 * pi,
  sin = Math.sin,
  cos = Math.cos;

export const MOON = 169;
const FARTHEST = 1.62,
  REACH = 2.2;
const degrees = pi / 180;
export const HOME: Record<Body, [number, number]> = { moon: [0.349 * degrees, -0.392 * degrees], earth: [-88 * degrees, 26 * degrees] };
export const REST = { moon: { x: -1.302, y: -0.751 }, earth: { x: -3.16, y: -1.82 } };
function sunlight(x: number, y: number): [number, number, number] {
  const distance = Math.hypot(x, y) || 1e-6,
    angle = FARTHEST * (1 - Math.exp(-distance / REACH));
  return [(sin(angle) * x) / distance, (-sin(angle) * y) / distance, cos(angle)];
}

const PLACE = `#version 300 es
precision highp float;
uniform vec2 uSize;
uniform vec3 uPlace;
uniform float uProgress, uDark, uPower;
uniform vec3 uSun;
vec4 clip(vec2 px) { return vec4(px / uSize * vec2(2, -2) + vec2(-1, 1), 0, 1); }
float backdrop() { return clamp(3.5 - 10.0 * uProgress, 0.0, 1.0); }
`;
const SHADE = `#version 300 es
precision highp float;
out vec4 color;
float overlap(float at, float halfWidth) { return max(0.0, min(at + 0.5, halfWidth) - max(at - 0.5, -halfWidth)); }
`;

const LINE_VERTEX = `${PLACE}
layout(location = 0) in vec3 aShape;
layout(location = 1) in vec4 aPen;
layout(location = 2) in vec3 aLight;
layout(location = 3) in vec3 aDark;
uniform float uEccentricity;
uniform vec4 uView;
out float vSide, vAlong;
flat out float vHalf, vDash;
out vec4 vColor;
const float RADIUS = 326.0, FAR = 1900.0;
void main() {
  bool orbit = aPen.w == 0.0;
  float f = orbit ? uProgress : 0.0;
  vec2 axes = mix(aShape.xy, RADIUS * vec2(1, sqrt(1.0 - uEccentricity * uEccentricity)), f);
  float turn = mix(aShape.z, uView.x, f), lean = uView.y * f;
  float angle = aPen.z + ${pi} * float(gl_VertexID >> 1) / ${SEGMENTS}.0;
  vec2 around = vec2(cos(angle), sin(angle));
  mat2 rotation = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec2 plain = rotation * (axes * around), course = rotation * (axes * vec2(-around.y, around.x));
  float near = FAR / (FAR - plain.y * sin(lean));
  vec2 point = uView.zw * f + vec2(plain.x, plain.y * cos(lean)) * near;
  vec2 normal = normalize(vec2(course.y * cos(lean), -course.x) + vec2(0, 1e-4));
  vHalf = aPen.x * uPlace.z * 0.5;
  vSide = (vHalf + 0.5) * (float(gl_VertexID & 1) * 2.0 - 1.0);
  vAlong = angle * axes.x * uPlace.z;
  vDash = aPen.w == 2.0 ? uPlace.z : 0.0;
  vec3 ink = mix(aLight, aDark, uDark);
  float cover = aPen.y;
  if (orbit && uPower > 0.0) {
    float depth = sqrt(max(aShape.x * aShape.x - aShape.y * aShape.y, 0.0));
    vec3 at = vec3(point.x, -point.y, depth * around.y);
    vec3 strand = normalize(vec3(course.x, -course.y, depth * around.x));
    float glint = dot(strand, normalize(uSun + vec3(0, 0, 1)));
    float facing = 0.5 + 0.5 * dot(normalize(at), uSun);
    float sheen = pow(1.0 - glint * glint, 7.0) * facing * facing;
    float down = dot(at, uSun);
    float umbra = smoothstep(0.0, -60.0, down) * (1.0 - smoothstep(140.0, 185.0, length(at - down * uSun)));
    float light = (0.84 + 0.2 * facing) * (1.0 - 0.62 * umbra);
    vec3 lit = mix(ink, mix(ink * 0.86, mix(ink, vec3(1, 0.95, 0.86), 0.42), uDark), sheen);
    ink = mix(ink, lit, uPower);
    cover *= mix(1.0, light + 0.5 * sheen, uPower);
  }
  vColor = vec4(ink, 1) * min(cover, 1.0) * (orbit ? 1.0 - f * f : backdrop());
  gl_Position = clip(uPlace.xy + point * uPlace.z + normal * vSide);
}`;
const LINE_FRAGMENT = `${SHADE}
in float vSide, vAlong;
flat in float vHalf, vDash;
in vec4 vColor;
void main() {
  float cover = overlap(vSide, vHalf);
  if (vDash > 0.0) cover *= overlap(mod(vAlong + 3.0 * vDash, 8.0 * vDash) - 4.0 * vDash, vDash);
  color = vColor * cover;
}`;

const MARK_VERTEX = `${PLACE}
layout(location = 0) in vec4 aBox;
layout(location = 1) in vec4 aKind;
uniform vec3 uInk;
out vec2 vAt;
flat out vec2 vBox;
flat out float vKind;
flat out vec4 vColor;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vBox = aBox.zw * uPlace.z;
  vAt = corner * (vBox + 0.75);
  vKind = aKind.y;
  vColor = vec4(uInk, 1) * aKind.z * mix(1.0, 1.0 - uProgress, aKind.w) * backdrop();
  float s = sin(aKind.x), c = cos(aKind.x);
  gl_Position = clip(uPlace.xy + aBox.xy * uPlace.z + mat2(c, s, -s, c) * vAt);
}`;
const MARK_FRAGMENT = `${SHADE}
in vec2 vAt;
flat in vec2 vBox;
flat in float vKind;
flat in vec4 vColor;
void main() {
  if (vKind == 1.0) {
    color = vColor * overlap(vAt.x, vBox.x) * overlap(vAt.y, vBox.y);
    return;
  }
  vec4 quarters = vec4(0);
  for (int i = 0; i < 36; i++) {
    vec2 p = vAt + (vec2(i % 6, i / 6) - 2.5) / 6.0;
    bool right = p.x > 0.0, below = p.y > 0.0;
    vec2 arm = vBox.x * (right == below ? vec2(1, 0.86) : vec2(0.86, 1));
    vec2 q = sqrt(abs(p) / arm);
    bool inside = vKind == 0.0 ? dot(p, p) < vBox.x * vBox.x : q.x + q.y < 1.0;
    if (inside) quarters[right ? (below ? 1 : 0) : (below ? 2 : 3)] += 1.0 / 36.0;
  }
  vec4 left = vec4(1) - quarters;
  color = vColor * (vKind == 0.0 ? dot(quarters, vec4(1)) : 1.0 - pow(left.x, 4.0) * pow(left.y, 3.0) * left.z * left.z * left.w);
}`;

const MOON_VERTEX = `${PLACE}
out vec2 vDisk;
uniform float uNear;
flat out float vRadius;
void main() {
  vRadius = mix(${MOON}.0, 47.0 * uNear, uProgress) * uPlace.z;
  vDisk = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * (1.0 + 1.0 / vRadius);
  gl_Position = clip(uPlace.xy + vDisk * vRadius);
}`;
const SPHERE = `${SHADE}
precision mediump samplerCube;
uniform sampler2D uGlobe;
uniform samplerCube uEast, uNorth;
uniform vec3 uSun;
uniform mat3 uTurn;
uniform float uPower, uDark, uBlend, uShare;
in vec2 vDisk;
flat in float vRadius;
float slope(samplerCube map, vec3 at) { float e = 2.0 * texture(map, at, -0.7).r - 1.0; return e / (1.0 - min(abs(e), 0.9)); }
vec3 tilted(vec3 up, float steep) {
  float ring = sqrt(max(1.0 - up.y * up.y, 1e-4));
  vec3 east = vec3(up.z, 0, -up.x) / ring, north = vec3(-up.x * up.y, ring * ring, -up.y * up.z) / ring;
  return normalize(up - steep * (slope(uEast, up) * east + slope(uNorth, up) * north));
}
vec3 front() {
  vec2 disk = vDisk * min(1.0, 0.999 / max(length(vDisk), 0.001));
  return vec3(disk.x, -disk.y, sqrt(1.0 - dot(disk, disk)));
}
vec4 seen(vec3 surface) {
  if (uBlend > 0.0) surface = mix(surface, texture(uGlobe, vDisk * 0.5 + 0.5).rgb, uBlend);
  return vec4(surface, 1) * clamp((1.0 - length(vDisk)) * vRadius + 0.5, 0.0, 1.0) * uShare;
}
`;
const MOON_FRAGMENT = `${SPHERE}
uniform sampler2D uMap;
uniform samplerCube uAlbedo, uHeight;
uniform float uSpun;
const float HEIGHT = 3.0 * 0.0076, GRAIN = 0.8;
float noise(vec3 at) {
  uvec3 cell = uvec3(at * vRadius * GRAIN + 8192.0);
  uint n = cell.x * 1664525u + cell.y * 22695477u + cell.z * 39916801u;
  n = ((n >> 16) ^ n) * 73244475u;
  n = ((n >> 16) ^ n) * 73244475u;
  return float(((n >> 16) ^ n) & 65535u) / 65535.0;
}
float height(vec3 at) { return (textureLod(uHeight, at, 0.0).r - 0.5) * HEIGHT; }
vec3 relit(float grain) {
  vec3 up = front(), at = uTurn * up, sunward = uTurn * uSun;
  float albedo = 0.2 + 0.65 * texture(uAlbedo, at, -0.7).r;
  float elevation = dot(up, uSun), sun = max(dot(tilted(at, 0.96), sunward), 0.0) * smoothstep(-0.1, 0.16, elevation);
  float shadow = 1.0;
  if (sun > 0.0 && elevation < 0.45) {
    vec3 from = at * (1.0 + height(at));
    float reach = 0.006 + 0.003 * grain;
    for (int i = 0; i < 12; i++) {
      vec3 along = from + sunward * reach;
      shadow = min(shadow, 0.5 + (length(along) - 1.0 - height(along)) / (0.07 * reach));
      reach *= 1.36;
    }
  }
  sun *= clamp(shadow, 0.0, 1.0);
  float shine = max(2.04 * albedo - 0.48, 0.04) * (0.95 * sun / (sun + max(up.z, 0.16)) + 0.53 * sun);
  shine *= 1.0 + 0.45 * dot(uSun.xy, uSun.xy) * (1.0 - uSun.z);
  shine *= mix(0.82 + 0.18 * smoothstep(0.0, 0.5, up.z), 1.0, uDark);
  float room = mix(0.36, 0.5, uDark);
  shine = shine < 0.42 ? shine : 0.42 + room * (1.0 - exp((0.42 - shine) / room));
  vec3 tint = mix(vec3(1.02, 0.975, 1.005), vec3(1.035, 1.01, 0.955), smoothstep(0.1, 0.5, shine));
  vec3 earthshine = vec3(0.088, 0.09, 0.106) * (0.24 + (2.2 - 0.7 * uSun.z) * albedo * (0.4 + 0.6 * up.z));
  return shine * tint + earthshine + (grain - 0.5) * (0.09 + 0.05 * shine);
}
void main() {
  vec3 surface = texture(uMap, vDisk * 0.5 + 0.5, -0.7).rgb;
  float live = max(uPower, uSpun);
  if (live > 0.0) surface = mix(surface, clamp(relit(noise(uTurn * front())), 0.0, 1.0), live);
  color = seen(surface);
}`;
const EARTH_FRAGMENT = `${SPHERE}
uniform samplerCube uDay, uLights, uWater;
void main() {
  vec3 up = front(), at = uTurn * up, map = texture(uDay, at, -0.7).rgb;
  float lights = texture(uLights, at, -0.7).r, glow = texture(uLights, at, 2.6).r, water = texture(uWater, at, -0.7).r;
  float elevation = dot(up, uSun), day = smoothstep(-0.1, 0.34, elevation), night = 1.0 - smoothstep(-0.14, 0.12, elevation);
  float shine = pow(max(dot(up, normalize(uSun + vec3(0, 0, 1))), 0.0), 22.0);
  vec3 surface = pow(map, vec3(0.84)) * vec3(1.5, 1.44, 1.4) * day * (0.3 + 0.75 * max(dot(tilted(at, 1.3), uTurn * uSun), 0.0));
  surface += vec3(0.95, 0.8, 0.62) * 0.2 * water * day * (shine + pow(shine, 5.0));
  surface += map * vec3(0.1, 0.13, 0.22) + vec3(0.005, 0.008, 0.018);
  surface += (vec3(1, 0.66, 0.3) * lights + vec3(1, 0.92, 0.75) * lights * lights + vec3(1, 0.5, 0.16) * 0.9 * glow) * night;
  surface += vec3(0.3, 0.56, 1) * 0.8 * pow(1.0 - up.z, 2.6) * smoothstep(-0.25, 0.5, elevation);
  surface = mix(surface, 1.0 - 0.3 * exp((0.7 - surface) / 0.3), step(0.7, surface));
  color = seen(surface);
}`;

const SHADOW_VERTEX = `${PLACE}
out vec2 vAt;
void main() {
  vAt = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * 3.6;
  gl_Position = clip(uPlace.xy + vAt * ${MOON}.0 * uPlace.z);
}`;
const SHADOW_FRAGMENT = `${SHADE}
uniform vec3 uSun;
uniform float uPower;
in vec2 vAt;
void main() {
  vec2 away = -uSun.xy * vec2(1, -1);
  float along = clamp(dot(vAt, away) / max(dot(away, away), 0.01), 0.0, 1.5);
  float blur = 0.16 + 0.75 * along;
  float shade = 1.0 - smoothstep(-blur, blur, length(vAt - away * along) - 1.0 + 0.3 * along);
  color = vec4(vec3(0.1, 0.07, 0.09), 1) * shade * (1.0 - along / 1.5 * 0.85) * 0.3 * uPower;
}`;

const HALO_VERTEX = `${PLACE}
uniform vec4 uBox, uCrop;
out vec2 vAt, vCrop;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vAt = uBox.xy + (corner * 2.0 - 1.0) * uBox.zw;
  vCrop = uCrop.xy + corner * uCrop.zw;
  gl_Position = clip(vAt);
}`;
const HALO_FRAGMENT = `${SHADE}
uniform sampler2D uHalo;
uniform vec3 uLamp;
uniform vec4 uBox, uCrop;
uniform float uDark, uPower;
in vec2 vAt, vCrop;
void main() {
  vec2 toward = uLamp.xy - vAt;
  float far = length(toward) / uLamp.z;
  vec2 lean = toward / max(length(toward), 1.0) * uLamp.z * min(far * 0.05, mix(0.011, 0.008, uDark)) * mix(1.0, -1.0, uDark);
  vec2 blurred = texture(uHalo, vCrop + lean / (2.0 * uBox.zw) * uCrop.zw).rg;
  float near = exp(-far * far * 5.5);
  float cover = mix(dot(blurred, vec2(0.2, 0.16)) * (0.16 + 0.88 * near), dot(blurred, vec2(0.16, 0.32)) * (0.08 + 0.92 * near), uDark);
  color = vec4(mix(vec3(0.1, 0.07, 0.09), vec3(1, 0.95, 0.88), uDark), 1) * cover * uPower;
}`;

function hsl(hue: number, saturation: number, lightness: number): Row {
  const reach = saturation * Math.min(lightness, 1 - lightness);
  return [0, 8, 4].map((n) => {
    const k = (n + hue / 30) % 12;
    return lightness - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
}

export const violet = (t: number, dark: boolean) => (dark ? hsl(257 + 50 * t, 0.97, 0.74) : hsl(255 + 48 * t, 0.62, 0.44));
export const orange = (t: number, dark: boolean) => (dark ? hsl(12 + 22 * t, 1, 0.54 + 0.16 * t) : hsl(12 + 22 * t, 0.96, 0.48 - 0.04 * t));

const INK = { light: [0x14, 0x14, 0x13].map((v) => v / 255), dark: [0xf2, 0xf2, 0xef].map((v) => v / 255) };

const LUNA = 0,
  HALO = 1,
  GLOBE = 2;
export const SLOTS = {
  moon: { uAlbedo: 3, uEast: 4, uNorth: 5, uHeight: 6 },
  earth: { uDay: 7, uLights: 8, uEast: 9, uNorth: 10, uWater: 11 },
};

function lines() {
  const rings = [
    [311, 0.8, 0.43, 2],
    [442, 0.65, 0.32, 2],
    [243, 0.6, 0.26, 1],
  ].flatMap(([radius, width, alpha, kind]) => [0, pi].map((start) => [radius, radius, 0, width, alpha, start, kind, ...INK.light, ...INK.dark]));
  const half = (start: number): Row[] => [
    ...Array.from({ length: 70 }, (_, i) => {
      const t = i / 69;
      return [...[371 + 39 * cos(t * pi), 157 - 91 * t, -1.33 + 0.98 * t], ...[0.93, start ? 0.48 : 0.6, start, 0], ...violet(t, false), ...violet(t, true)];
    }),
    ...Array.from({ length: 95 }, (_, i) => {
      const t = i / 94;
      return [
        ...[568 - 248 * t, 104 - 62 * t, -0.48 + 0.53 * (t - 0.5)],
        ...(i ? [1, 0.69] : [1.7, 1]),
        ...[start, 0],
        ...orange(t, false),
        ...orange(t, true),
      ];
    }),
  ];
  return { behind: [...rings, ...half(pi)], front: half(0) };
}

function marks() {
  let seed = 545;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dust: Row[] = [];
  for (let i = 0; i < 430; i++) {
    const a = rand() * tau,
      r = 210 + rand() * 380,
      x = r * cos(a),
      y = r * sin(a);
    if (x < -315 && Math.abs(y) < 220) continue;
    const alpha = 0.15 + rand() * 0.56,
      radius = rand() * 1.03 + 0.33;
    dust.push([x, y, radius, radius, 0, 0, alpha, 1]);
  }
  for (const [x, y, r] of [
    [-284, -237, 10],
    [302, 176, 8],
    [-150, 318, 6],
    [236, -295, 5],
    [-362, 103, 5],
    [119, 251, 11],
    [-55, -345, 5],
  ])
    dust.push([x, y, r, r, 0, 2, 1, 0]);
  const scale: Row[] = [];
  for (let i = 0; i < 180; i++) {
    const a = (i * tau) / 180,
      length = i % 5 ? 4 : 10,
      r = 320 + length / 2;
    if (sin(a * 3) >= 0.18) scale.push([r * cos(a), r * sin(a), length / 2, 0.375, a, 1, i % 5 ? 0.34 : 0.74, 0]);
  }
  for (const a of [-2.11, 0.19, 2.04]) scale.push([311 * cos(a), 311 * sin(a), 2.7, 2.7, 0, 0, 1, 0]);
  return { dust, scale };
}

export function orbits(canvas: HTMLCanvasElement): Orbits | null {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false })!;
  if (!gl) return null;
  const FACES = Array.from({ length: 6 }, (_, i) => gl.TEXTURE_CUBE_MAP_POSITIVE_X + i);
  const program = (vertex: string, fragment: string) => {
    const built = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(built, shader);
    }
    gl.linkProgram(built);
    const places = new Map<string, WebGLUniformLocation | null>();
    return {
      use: () => gl.useProgram(built),
      at(name: string) {
        if (!places.has(name)) places.set(name, gl.getUniformLocation(built, name));
        return places.get(name)!;
      },
    };
  };
  const rows = (data: Row[], sizes: number[]) => {
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data.flat()), gl.STATIC_DRAW);
    const stride = 4 * sizes.reduce((sum, size) => sum + size, 0);
    sizes.reduce((offset, size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(i, 1);
      return offset + 4 * size;
    }, 0);
    return (vertices: number) => {
      gl.bindVertexArray(array);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, vertices, data.length);
    };
  };
  const { behind, front } = lines(),
    { dust, scale } = marks();
  const pictures: (TexImageSource | undefined)[] = [];
  let parts: ReturnType<typeof build>, glow: Halo | undefined, drawn: Scene | undefined;
  function build() {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    const texture = (slot: number, kind: number, sides: number[]) => {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(kind, gl.createTexture());
      for (const side of sides) gl.texImage2D(side, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0x17, 0x14, 0x1b, 255]));
      gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, slot === HALO ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };
    for (const slot of [HALO, GLOBE, LUNA]) texture(slot, gl.TEXTURE_2D, [gl.TEXTURE_2D]);
    for (const slot of Object.values(SLOTS).flatMap((slots) => Object.values(slots))) texture(slot, gl.TEXTURE_CUBE_MAP, FACES);
    const line = [3, 4, 3, 3],
      mark = [4, 4];
    return {
      line: program(LINE_VERTEX, LINE_FRAGMENT),
      mark: program(MARK_VERTEX, MARK_FRAGMENT),
      moon: program(MOON_VERTEX, MOON_FRAGMENT),
      earth: program(MOON_VERTEX, EARTH_FRAGMENT),
      shadow: program(SHADOW_VERTEX, SHADOW_FRAGMENT),
      halo: program(HALO_VERTEX, HALO_FRAGMENT),
      behind: rows(behind, line),
      front: rows(front, line),
      dust: rows(dust, mark),
      scale: rows(scale, mark),
      disk: gl.createVertexArray(),
    };
  }
  function load(slot: number, picture = pictures[slot]) {
    pictures[slot] = picture;
    if (!picture || gl.isContextLost()) return;
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    if (slot !== HALO) gl.generateMipmap(gl.TEXTURE_2D);
  }
  function face(slot: number, side: number, sheet: ImageBitmap, column: number) {
    if (gl.isContextLost()) return;
    gl.activeTexture(gl.TEXTURE0 + slot);
    const [inside, format] = slot === SLOTS.earth.uDay ? [gl.RGBA8, gl.RGBA] : [gl.R8, gl.RED];
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, column * FACE);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, side * FACE);
    gl.texImage2D(FACES[side], 0, inside, FACE, FACE, 0, format, gl.UNSIGNED_BYTE, sheet);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    if (side === 5) gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
  }
  function draw(scene: Scene) {
    drawn = scene;
    if (gl.isContextLost()) return;
    const { x, y, unit, progress, eccentricity, dark, view, center, lamp, word, lift, earth, turns, spun } = scene,
      power = lamp.power * Math.max(0, 1 - 2 * progress),
      sun = sunlight(lamp.x, lamp.y);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const use = ({ use, at }: (typeof parts)['line']) => {
      use();
      gl.uniform2f(at('uSize'), canvas.width, canvas.height);
      gl.uniform3f(at('uPlace'), x, y, unit);
      gl.uniform1f(at('uProgress'), progress);
      gl.uniform1f(at('uPower'), power);
      gl.uniform3fv(at('uSun'), sun);
      gl.uniform1f(at('uDark'), Number(dark));
      return at;
    };
    const square = () => {
      gl.bindVertexArray(parts.disk);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    if (power > 0 && !dark) {
      use(parts.shadow);
      square();
    }
    if (power > 0 && glow) {
      const at = use(parts.halo),
        { image, density, sprites } = glow;
      gl.uniform1i(at('uHalo'), HALO);
      gl.uniform3f(at('uLamp'), x + lamp.x * MOON * unit, y + lamp.y * MOON * unit, 1000 * unit);
      sprites.forEach((sprite, i) => {
        const moved = i === 1 ? word : { x: 0, y: 0, scale: 1 };
        gl.uniform4f(at('uBox'), sprite.x + moved.x, sprite.y + moved.y + lift, (sprite.width / 2) * moved.scale, (sprite.height / 2) * moved.scale);
        gl.uniform4f(at('uCrop'), 0, (sprite.top * density) / image.height, (sprite.width * density) / image.width, (sprite.height * density) / image.height);
        square();
      });
    }
    if (progress < 0.35) {
      const at = use(parts.mark);
      gl.uniform3fv(at('uInk'), INK[dark ? 'dark' : 'light']);
      parts.dust(4);
      parts.scale(4);
    }
    const ribbons = (half: (vertices: number) => void) => {
      if (progress === 1) return;
      const at = use(parts.line);
      gl.uniform1f(at('uEccentricity'), eccentricity);
      gl.uniform4f(at('uView'), view.heading - pi * Math.round((view.heading + 0.66) / pi), view.tilt, center.x, center.y);
      half(2 * SEGMENTS + 2);
    };
    ribbons(parts.behind);
    const ball = (body: Body, share: number) => {
      const at = use(parts[body]);
      for (const [name, slot] of Object.entries(SLOTS[body])) gl.uniform1i(at(name), slot);
      gl.uniform1i(at('uMap'), LUNA);
      gl.uniform1i(at('uGlobe'), GLOBE);
      gl.uniformMatrix3fv(at('uTurn'), true, turns[body]);
      gl.uniform1f(at('uSpun'), spun);
      gl.uniform1f(at('uBlend'), pictures[GLOBE] ? Math.max(0, Math.min(1, 2.5 * progress - 1.5)) : 0);
      gl.uniform1f(at('uNear'), view.near);
      gl.uniform1f(at('uShare'), share);
      square();
    };
    if (earth < 1) ball('moon', 1);
    if (earth > 0) ball('earth', earth);
    ribbons(parts.front);
  }
  canvas.addEventListener('webglcontextlost', (ev) => ev.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => {
    parts = build();
    for (const slot of [LUNA, HALO, GLOBE]) load(slot);
    if (drawn) draw(drawn);
  });
  parts = build();
  return {
    draw,
    moon: (image) => load(LUNA, image),
    globe: (image) => load(GLOBE, image),
    face,
    halo(next) {
      glow = next;
      load(HALO, next.image);
    },
  };
}
