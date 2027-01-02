export type Vector = [number, number, number];
type Face = { points: Vector[]; normal: Vector; paint: (light: number, front: boolean) => void };
export type Tones = { ink: string; orange: string };

const BUS: Vector = [8.5, 7, 7];
const SUN = unit([-0.42, -0.5, 0.76]);

const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function unit(a: Vector): Vector {
  const size = Math.hypot(...a) || 1;
  return [a[0] / size, a[1] / size, a[2] / size];
}

export function spacecraft(pen: CanvasRenderingContext2D, [along, side, up]: [Vector, Vector, Vector], { ink, orange }: Tones) {
  const faces: Face[] = [];
  const look = ([a, b, c]: Vector): Vector => [0, 1, 2].map((k) => a * along[k] + b * side[k] + c * up[k]) as Vector;
  const trace = (points: Vector[], closed = true) => {
    pen.beginPath();
    for (const point of points) pen.lineTo(point[0], point[1]);
    if (closed) pen.closePath();
  };
  const fill = (color: string, light: number) => {
    pen.fillStyle = color;
    pen.fill();
    pen.fillStyle = light < 0.62 ? '#000' : '#fff';
    pen.globalAlpha = light < 0.62 ? (0.62 - light) * 1.1 : (light - 0.62) * 0.75;
    pen.fill();
    pen.globalAlpha = 1;
  };
  const stroke = (color: string, width: number, alpha = 1) => {
    pen.globalAlpha = alpha;
    pen.strokeStyle = color;
    pen.lineWidth = width;
    pen.stroke();
    pen.globalAlpha = 1;
  };
  const face = (corners: Vector[], normal: Vector, paint: Face['paint']) => faces.push({ points: corners.map(look), normal: look(normal), paint });

  for (const axis of [0, 1, 2])
    for (const sign of [-1, 1]) {
      const normal = [0, 0, 0] as Vector,
        [p, q] = [(axis + 1) % 3, (axis + 2) % 3];
      normal[axis] = sign;
      if (look(normal)[2] <= 0) continue;
      const corners = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([i, j]) => {
        const corner = [0, 0, 0] as Vector;
        corner[axis] = sign * BUS[axis];
        corner[p] = i * BUS[p];
        corner[q] = j * BUS[q];
        return corner;
      });
      face(corners, normal, (light) => {
        trace(corners.map(look));
        fill(orange, 0.3 + 0.55 * light);
        pen.lineJoin = 'round';
        stroke('#000', 0.7, 0.45);
      });
    }

  const sun: Vector = [dot(SUN, along), 0, dot(SUN, up)],
    facing = unit(sun),
    across: Vector = [facing[2], 0, -facing[0]];
  for (const sign of [-1, 1]) {
    const at = (reach: number, wide: number): Vector => [across[0] * wide, sign * reach, across[2] * wide],
      near = 14,
      far = 39,
      half = 8.2,
      edge = [at(near, -half), at(far, -half), at(far, half), at(near, half)];
    face(edge, facing, (_, front) => {
      pen.lineCap = 'round';
      for (const wide of [-half * 0.6, half * 0.6]) {
        trace([look([0, sign * BUS[1], 0]), look(at(near, wide))], false);
        stroke(ink, 1.2);
      }
      pen.lineCap = 'butt';
      trace(edge.map(look));
      pen.fillStyle = front ? '#232a52' : '#8d8d8d';
      pen.fill();
      if (front) {
        const [a, b] = [look(at(near, -half)), look(at(far, half))],
          sheen = pen.createLinearGradient(a[0], a[1], b[0], b[1]);
        sheen.addColorStop(0, 'rgba(150, 175, 255, 0.55)');
        sheen.addColorStop(0.45, 'rgba(150, 175, 255, 0.05)');
        sheen.addColorStop(1, 'rgba(150, 175, 255, 0.3)');
        pen.fillStyle = sheen;
        pen.fill();
        pen.beginPath();
        for (const k of [1, 2, 3, 4, 5, 6, 7, 8]) {
          const reach = near + ((far - near) * k) / 9;
          pen.moveTo(...(look(at(reach, -half)).slice(0, 2) as [number, number]));
          pen.lineTo(...(look(at(reach, half)).slice(0, 2) as [number, number]));
        }
        for (const wide of [-half / 3, half / 3]) {
          pen.moveTo(...(look(at(near, wide)).slice(0, 2) as [number, number]));
          pen.lineTo(...(look(at(far, wide)).slice(0, 2) as [number, number]));
        }
        stroke('#c9d4ff', 0.45, 0.6);
      }
      trace(edge.map(look));
      stroke(ink, 1.1);
    });
  }

  const ring = (radius: number, height: number) =>
    Array.from({ length: 24 }, (_, i): Vector => [radius * Math.cos((i * Math.PI) / 12), radius * Math.sin((i * Math.PI) / 12), height]);
  const rim = ring(6, BUS[2] + 5.2),
    foot = ring(1.4, BUS[2] + 0.4);
  face(rim, [0, 0, 1], (_, front) => {
    const outer = rim.map(look),
      inner = foot.map(look);
    const shell = () => {
      for (let i = 0; i < 24; i++) {
        const j = (i + 1) % 24;
        trace([inner[i], inner[j], outer[j], outer[i]]);
        pen.fillStyle = '#b9b9b6';
        pen.fill();
        stroke('#b9b9b6', 0.4);
      }
    };
    shell();
    trace(outer);
    pen.fillStyle = front ? '#f4f4f0' : '#9d9d9a';
    pen.fill();
    stroke('#3a3a38', 0.7);
    if (!front) return;
    const tip = look([0, 0, BUS[2] + 9]);
    for (const i of [2, 10, 18]) {
      trace([outer[i], tip], false);
      stroke('#3a3a38', 0.5);
    }
    pen.beginPath();
    pen.arc(tip[0], tip[1], 1.1, 0, 2 * Math.PI);
    pen.fillStyle = '#3a3a38';
    pen.fill();
  });

  const depth = ({ points }: Face) => points.reduce((sum, point) => sum + point[2], 0) / points.length;
  for (const { normal, paint } of faces.sort((a, b) => depth(a) - depth(b))) paint(Math.max(0, dot(normal, SUN)), normal[2] > 0);
}
