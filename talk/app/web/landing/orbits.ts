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
};
export type Sprite = { x: number; y: number; width: number; height: number; top: number };
export type Halo = { image: HTMLCanvasElement; density: number; sprites: Sprite[] };
export type Orbits = {
  draw(scene: Scene): void;
  moon(image: TexImageSource): void;
  globe(image: TexImageSource): void;
  relief(image: TexImageSource): void;
  halo(halo: Halo): void;
};
type Row = number[];

const SEGMENTS = 128;
const pi = Math.PI,
  tau = 2 * pi,
  sin = Math.sin,
  cos = Math.cos;

export const MOON = 169;
const FARTHEST = 1.62,
  REACH = 2.2;
export const REST = { x: -1.302, y: -0.751 };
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
  float heading = uView.x + ${pi} * round((aShape.z - uView.x) / ${pi});
  float turn = mix(aShape.z, heading, f), lean = uView.y * f;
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
const MOON_FRAGMENT = `${SHADE}
uniform sampler2D uMoon, uRelief, uGlobe;
uniform vec3 uSun;
uniform float uPower, uDark, uTurn;
in vec2 vDisk;
flat in float vRadius;
const float SLOPE = 3.2, HEIGHT = 3.0 * 0.0076;
float tile(vec2 disk, vec2 corner, float bias) { return texture(uRelief, (disk * 0.49609375 + 0.5 + corner) * 0.5, bias).r; }
float slope(float code) { float e = 2.0 * code - 1.0; return 0.3 * e / (1.0 - min(abs(e), 0.9)); }
float noise(uvec2 at) {
  uint n = at.x * 1664525u + at.y * 22695477u;
  n = ((n >> 16) ^ n) * 73244475u;
  n = ((n >> 16) ^ n) * 73244475u;
  return float(((n >> 16) ^ n) & 65535u) / 65535.0;
}
float height(vec2 disk) { return (textureLod(uRelief, (disk * 0.49609375 + 1.5) * 0.5, 0.0).r - 0.5) * HEIGHT; }
vec3 relit(float grain) {
  vec2 disk = vDisk * min(1.0, 0.999 / max(length(vDisk), 0.001));
  vec3 up = vec3(disk.x, -disk.y, sqrt(1.0 - dot(disk, disk)));
  float ring = sqrt(1.0 - up.y * up.y);
  vec3 east = vec3(up.z, 0, -up.x) / ring, north = vec3(-up.x * up.y, ring * ring, -up.y * up.z) / ring;
  vec3 ground = normalize(up - SLOPE * (slope(tile(disk, vec2(1, 0), -0.7)) * east + slope(tile(disk, vec2(0, 1), -0.7)) * north));
  float albedo = 0.2 + 0.65 * tile(disk, vec2(0), -0.7);
  float elevation = dot(up, uSun), sun = max(dot(ground, uSun), 0.0) * smoothstep(-0.1, 0.16, elevation);
  float shadow = 1.0;
  if (sun > 0.0 && elevation < 0.45) {
    vec3 from = up * (1.0 + height(disk));
    float reach = 0.006 + 0.003 * grain;
    for (int i = 0; i < 12; i++) {
      vec3 at = from + uSun * reach;
      float far = length(at);
      shadow = min(shadow, 0.5 + (far - 1.0 - height(at.xy * vec2(1, -1) / far)) / (0.07 * reach));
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
  vec3 surface = texture(uMoon, vDisk * 0.5 + 0.5, -0.7).rgb;
  if (uPower > 0.0) surface = mix(surface, clamp(relit(noise(uvec2(gl_FragCoord.xy))), 0.0, 1.0), uPower);
  if (uTurn > 0.0) surface = mix(surface, texture(uGlobe, vDisk * 0.5 + 0.5).rgb, uTurn);
  color = vec4(surface, 1) * clamp((1.0 - length(vDisk)) * vRadius + 0.5, 0.0, 1.0);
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
  RELIEF = 1,
  HALO = 2,
  GLOBE = 3;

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
    for (const slot of [RELIEF, HALO, GLOBE, LUNA]) {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0x17, 0x14, 0x1b, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, slot === HALO ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    const line = [3, 4, 3, 3],
      mark = [4, 4];
    return {
      line: program(LINE_VERTEX, LINE_FRAGMENT),
      mark: program(MARK_VERTEX, MARK_FRAGMENT),
      moon: program(MOON_VERTEX, MOON_FRAGMENT),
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
    if (slot === RELIEF) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, picture);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    if (slot !== HALO) gl.generateMipmap(gl.TEXTURE_2D);
  }
  function draw(scene: Scene) {
    drawn = scene;
    if (gl.isContextLost()) return;
    const { x, y, unit, progress, eccentricity, dark, view, center, lamp, word, lift } = scene,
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
      gl.uniform4f(at('uView'), view.heading, view.tilt, center.x, center.y);
      half(2 * SEGMENTS + 2);
    };
    ribbons(parts.behind);
    const at = use(parts.moon);
    gl.uniform1i(at('uMoon'), LUNA);
    gl.uniform1i(at('uRelief'), RELIEF);
    gl.uniform1i(at('uGlobe'), GLOBE);
    gl.uniform1f(at('uTurn'), pictures[GLOBE] ? Math.max(0, Math.min(1, 1.6 * progress - 0.6)) : 0);
    gl.uniform1f(at('uNear'), view.near);
    square();
    ribbons(parts.front);
  }
  canvas.addEventListener('webglcontextlost', (ev) => ev.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => {
    parts = build();
    for (const slot of [LUNA, RELIEF, HALO, GLOBE]) load(slot);
    if (drawn) draw(drawn);
  });
  parts = build();
  return {
    draw,
    moon: (image) => load(LUNA, image),
    globe: (image) => load(GLOBE, image),
    relief: (image) => load(RELIEF, image),
    halo(next) {
      glow = next;
      load(HALO, next.image);
    },
  };
}
