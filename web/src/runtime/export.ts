import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { Clock } from '../scene.js';
import { REVOLUTION_SECONDS, loopPosition, loopSeconds, positionIndex, positionProgress } from './readouts.js';

/** The longest export allowed, in frames and in seconds. One loop of 72 s at 60 fps, 4320 frames, needs `{frames: 4320, seconds: 72}` or more. */
export interface ExportLimits {
  frames: number;
  seconds: number;
}

/** The longest export allowed by default, in frames and in seconds. A longer export is refused unless `limits` of ExportOptions raises them. */
export const EXPORT_LIMITS: Readonly<ExportLimits> = { frames: 2000, seconds: 90 };
export const EXPORT_FPS = [24, 30, 60] as const;
export const EXPORT_LOOPS = [1, 2, 3, 4] as const;

export interface Schedule {
  count: number;
  duration: number;
  index(k: number): number;
  progress(k: number): number;
}

export function frameSchedule(frameCount: number, fps: number, loops: number, speed = 1, start = 0, seconds = REVOLUTION_SECONDS): Schedule {
  const count = Math.round((loops * seconds * fps) / speed);
  const at = (k: number) => loopPosition(start, k, fps, frameCount, speed, seconds);
  return {
    count,
    duration: count / fps,
    index: (k: number) => positionIndex(at(k), frameCount),
    progress: (k: number) => positionProgress(at(k), frameCount),
  };
}

export function checkExport(count: number, fps: number, limits: ExportLimits = EXPORT_LIMITS): string | null {
  if (!(count >= 1)) return `the frame count of the export is ${count}, not a count of at least one`;
  if (count > limits.frames) {
    return `${count} frames is more than the ${limits.frames} an export may have: lower the frame rate or the loops, or raise the speed`;
  }
  if (count / fps > limits.seconds) {
    return `${(count / fps).toFixed(1)} s is longer than the ${limits.seconds} s an export may last: lower the loops or raise the speed`;
  }
  return null;
}

export function defaultExportFps(frameCount: number, speed: number, seconds = REVOLUTION_SECONDS): number | null {
  for (const fps of [...EXPORT_FPS].reverse()) if (checkExport(frameSchedule(frameCount, fps, 1, speed, 0, seconds).count, fps) === null) return fps;
  return null;
}

/** A size of the video export, whose sizes are given by {@link sizePreset}. */
export type SizePreset = '720p' | '1080p' | 'panels';

/** The size of a video. */
export interface ExportSize {
  /** The size of the video in video pixels, as `width` and `height`. */
  width: number;
  height: number;
  /** Video pixels per CSS pixel. The layout is made at width / pixelRatio CSS pixels, hence a higher ratio displays it at a higher density. */
  pixelRatio: number;
}

/**
 * The {@link ExportSize} of a preset at `fps`, e.g. for an export dialog of a page.
 *
 * - `720p` is 1280 by 720 at a pixel ratio of 1. - `1080p` is the same layout at 1920 by 1080 and a pixel ratio of 1.5. - `panels` is
 * `panelArea`, the panel area in CSS pixels rounded down to even sides, at the whole pixel ratio nearest `devicePixelRatio` and at most 2.
 * The ratio is lowered in eighths until a level of H.264 up to 5.2 takes the size at `fps` and neither side exceeds 4096.
 */
export function sizePreset(preset: SizePreset, panelArea = { w: 1280, h: 720 }, devicePixelRatio = 1, fps = 30): ExportSize {
  if (preset === '720p') return { width: 1280, height: 720, pixelRatio: 1 };
  if (preset === '1080p') return { width: 1920, height: 1080, pixelRatio: 1.5 };
  const even = (x: number) => Math.max(2, 2 * Math.floor(x / 2));
  const w = even(panelArea.w);
  const h = even(panelArea.h);
  let size: ExportSize = { width: w, height: h, pixelRatio: 1 };
  for (let eighths = 8 * Math.min(2, Math.max(1, Math.round(devicePixelRatio))); eighths >= 1; eighths--) {
    const ratio = eighths / 8;
    size = { width: even(w * ratio), height: even(h * ratio), pixelRatio: ratio };
    if (avcFits(size.width, size.height, fps)) break;
  }
  return size;
}

const AVC_LEVELS: [number, number, number][] = [
  [30, 1620, 40500],
  [31, 3600, 108000],
  [32, 5120, 216000],
  [40, 8192, 245760],
  [42, 8704, 522240],
  [50, 22080, 589824],
  [51, 36864, 983040],
  [52, 36864, 2073600],
];

export const AVC_MAX_SIDE = 4096;

export function avcFits(width: number, height: number, fps: number): boolean {
  return width % 2 === 0 && height % 2 === 0 && Math.max(width, height) <= AVC_MAX_SIDE && avcCodec(width, height, fps) !== null;
}

export function avcCodec(width: number, height: number, fps: number, profile: 'high' | 'main' | 'baseline' = 'high'): string | null {
  const wm = Math.ceil(width / 16);
  const hm = Math.ceil(height / 16);
  const fs = wm * hm;
  const level = AVC_LEVELS.find(([, maxFs, maxRate]) => fs <= maxFs && fs * fps <= maxRate && Math.max(wm, hm) <= Math.sqrt(8 * maxFs));
  if (level === undefined) return null;
  const p = { high: '6400', main: '4d40', baseline: '42e0' }[profile];
  return `avc1.${p}${level[0].toString(16).padStart(2, '0')}`;
}

export function exportBitrate(width: number, height: number, fps: number): number {
  return Math.round(Math.min(40e6, Math.max(1e6, 0.08 * width * height * fps)));
}

export class Mp4Writer {
  private readonly muxer: Muxer<ArrayBufferTarget>;

  constructor(width: number, height: number, fps: number) {
    if (width % 2 !== 0 || height % 2 !== 0) throw new Error(`an MP4 export needs even sides, not ${width} by ${height}`);
    this.muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width, height, frameRate: fps }, fastStart: 'in-memory' });
  }

  add(data: Uint8Array, key: boolean, timestamp: number, duration: number, meta?: EncodedVideoChunkMetadata): void {
    const config = meta?.decoderConfig;
    if (config !== undefined) {
      if (!config.codec.startsWith('avc1.')) throw new Error(`an MP4 export contains H.264 only, not ${config.codec}`);
      if (config.description === undefined) throw new Error('the H.264 encoder did not give an avcC record. Configure it with avc: { format: "avc" }');
    }
    this.muxer.addVideoChunkRaw(data, key ? 'key' : 'delta', timestamp, duration, meta);
  }

  finish(): Uint8Array {
    this.muxer.finalize();
    return new Uint8Array(this.muxer.target.buffer);
  }
}

/** The options of a video export. */
export interface ExportOptions {
  /** A preset, or an explicit size. Defaults to `720p`. */
  size?: SizePreset | ExportSize;
  /** The frames per second. Defaults to 30. */
  fps?: number;
  /** The number of loops of the clock in the video. Defaults to 1. */
  loops?: number;
  /** The playback speed, by default that of the viewer. A loop lasts `clock.seconds`, or 8 s per revolution (rule `revolutions`), divided by the speed. */
  speed?: number;
  /** The frame index of the first frame. Defaults to 0. */
  start?: number;
  /** Whether each frame contains the panel area alone, as on a kiosk page, rather than over the caption. Defaults to the attribute `kiosk` of the viewer. */
  kiosk?: boolean;
  /** The longest export allowed, by default {@link EXPORT_LIMITS}. */
  limits?: ExportLimits;
  /** The target bitrate in bits per second, by default 0.08 bits per pixel per frame, within 1 to 40 Mbit/s. */
  bitrate?: number;
  /**
   * The frames from one key frame to the next, by default twice the frame rate. Infinity, for a video that loops on a slide, avoids the
   * jump of the picture at each key frame of a software encoder.
   */
  keyFrameInterval?: number;
  /** The hardware acceleration asked of the H.264 encoder, by default `no-preference`. */
  hardwareAcceleration?: HardwareAcceleration;
  /** Called with the encoder configuration the browser accepted, before the first frame. */
  onConfig?: (config: VideoEncoderConfig) => void;
  /** Called with each frame, as a canvas, and its index before it is encoded, e.g. to keep a still for a poster. */
  onFrame?: (frame: HTMLCanvasElement, k: number) => void;
  /** Called after each frame with the number of frames done and the total. */
  onProgress?: (done: number, total: number) => void;
  /** Cancels the export when it aborts. */
  signal?: AbortSignal;
}

export interface Picture {
  draw(g: CanvasRenderingContext2D, index: number, q: number): void | Promise<void>;
  close(): void;
}

export interface ExportSource {
  clock: Clock;
  panelArea: { w: number; h: number };
  open(w: number, h: number, ratio: number): Promise<Picture>;
}

export function webCodecsMissing(): string | null {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return 'this browser does not have a WebCodecs video encoder';
  return null;
}

export async function chooseConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
  hardwareAcceleration: HardwareAcceleration = 'no-preference',
): Promise<VideoEncoderConfig> {
  if (!avcFits(width, height, fps)) {
    throw new Error(
      `${width} by ${height} at ${fps} fps is past H.264, which needs even sides, at most ${AVC_MAX_SIDE} pixels a side, and a frame size and rate within level 5.2`,
    );
  }
  for (const profile of ['high', 'main', 'baseline'] as const) {
    const codec = avcCodec(width, height, fps, profile)!;
    const config: VideoEncoderConfig = { codec, width, height, bitrate, framerate: fps, hardwareAcceleration, avc: { format: 'avc' } };
    if ((await VideoEncoder.isConfigSupported(config)).supported === true) return config;
  }
  throw new Error(`this browser does not have an H.264 encoder for ${width} by ${height} at ${fps} fps, and an MP4 that QuickTime opens needs H.264`);
}

const ENCODER_QUEUE_LIMIT = 4;

const yieldToPage = (ms: number) => new Promise((r) => setTimeout(r, ms));

function blackCanvasWithoutSubpixelText(width: number, height: number): { frame: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const frame = document.createElement('canvas');
  frame.width = width;
  frame.height = height;
  const g = frame.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, width, height);
  return { frame, g };
}

function fullRangeVideoFrame(g: CanvasRenderingContext2D, width: number, height: number, time: { timestamp: number; duration: number }): VideoFrame {
  const pixels = g.getImageData(0, 0, width, height).data;
  return new VideoFrame(pixels, { format: 'RGBX', codedWidth: width, codedHeight: height, ...time });
}

/** The options of an image export. */
export interface ImageOptions {
  /** Image pixels per CSS pixel, by default the whole ratio nearest `devicePixelRatio`, from 1 to 2. */
  pixelRatio?: number;
  /** Whether the image contains the panel area alone, as on a kiosk page, rather than over the caption. Defaults to the attribute `kiosk` of the viewer. */
  kiosk?: boolean;
  /**
   * Whether the rows and the columns at the border of the image in which every pixel has the color of the background are cut, with a margin of 8 CSS
   * pixels kept around what is displayed. The color of the top left pixel is taken as the background. Defaults to false.
   */
  trim?: boolean;
}

const TRIM_MARGIN = 8;
const TRIM_TOLERANCE = 2;

export function trimBox(pixels: Uint8ClampedArray, width: number, height: number, margin: number): { x: number; y: number; width: number; height: number } {
  const [r, g, b] = [pixels[0]!, pixels[1]!, pixels[2]!];
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      if (Math.abs(pixels[i]! - r) <= TRIM_TOLERANCE && Math.abs(pixels[i + 1]! - g) <= TRIM_TOLERANCE && Math.abs(pixels[i + 2]! - b) <= TRIM_TOLERANCE)
        continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return { x: 0, y: 0, width, height };
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  return { x, y, width: Math.min(width, right + 1 + margin) - x, height: Math.min(height, bottom + 1 + margin) - y };
}

function cropped(frame: HTMLCanvasElement, g: CanvasRenderingContext2D, margin: number): HTMLCanvasElement {
  const box = trimBox(g.getImageData(0, 0, frame.width, frame.height).data, frame.width, frame.height, margin);
  if (box.width === frame.width && box.height === frame.height) return frame;
  const out = document.createElement('canvas');
  out.width = box.width;
  out.height = box.height;
  out.getContext('2d')!.drawImage(frame, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  return out;
}

export async function exportImage(source: ExportSource, index: number, q: number, options: ImageOptions = {}): Promise<Blob> {
  const ratio = options.pixelRatio ?? Math.min(2, Math.max(1, Math.round(typeof window === 'undefined' ? 1 : window.devicePixelRatio)));
  const w = Math.max(1, Math.round(source.panelArea.w));
  const h = Math.max(1, Math.round(source.panelArea.h));
  const picture = await source.open(w, h, ratio);
  try {
    const { frame, g } = blackCanvasWithoutSubpixelText(Math.round(w * ratio), Math.round(h * ratio));
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    await picture.draw(g, index, q);
    const image = options.trim === true ? cropped(frame, g, Math.round(TRIM_MARGIN * ratio)) : frame;
    return await new Promise<Blob>((resolve, reject) =>
      image.toBlob((blob) => (blob === null ? reject(new Error('the browser did not encode the image as a PNG')) : resolve(blob)), 'image/png'),
    );
  } finally {
    picture.close();
  }
}

export async function exportVideo(source: ExportSource, options: ExportOptions = {}): Promise<Blob> {
  const missing = webCodecsMissing();
  if (missing !== null) throw new Error(missing);
  const fps = options.fps ?? 30;
  const size =
    typeof options.size === 'object'
      ? options.size
      : sizePreset(options.size ?? '720p', source.panelArea, typeof window === 'undefined' ? 1 : window.devicePixelRatio, fps);
  const clock = source.clock;
  const schedule = frameSchedule(clock.frame_count, fps, options.loops ?? 1, options.speed ?? 1, options.start ?? 0, loopSeconds(clock));
  const refused = checkExport(schedule.count, fps, options.limits);
  if (refused !== null) throw new Error(refused);
  const keyEvery = options.keyFrameInterval ?? 2 * fps;
  if (!(keyEvery >= 1)) throw new Error(`the key-frame interval is ${keyEvery}, not a count of at least one frame`);
  const { width, height, pixelRatio: ratio } = size;
  const signal = options.signal;
  const aborted = () => new DOMException('the export was canceled', 'AbortError');
  if (signal?.aborted) throw aborted();

  const config = await chooseConfig(width, height, fps, options.bitrate ?? exportBitrate(width, height, fps), options.hardwareAcceleration);
  options.onConfig?.(config);
  const writer = new Mp4Writer(width, height, fps);
  let failure: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      try {
        writer.add(data, chunk.type === 'key', chunk.timestamp, chunk.duration ?? Math.round(1e6 / fps), meta);
      } catch (e) {
        failure ??= e;
      }
    },
    error: (e) => (failure = e),
  });
  encoder.configure(config);
  let picture: Picture | null = null;
  try {
    picture = await source.open(width / ratio, height / ratio, ratio);
    const { frame, g } = blackCanvasWithoutSubpixelText(width, height);
    for (let k = 0; k < schedule.count; k++) {
      if (signal?.aborted) throw aborted();
      if (failure !== null) throw failure;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      await picture.draw(g, schedule.index(k), schedule.progress(k));
      options.onFrame?.(frame, k);
      const video = fullRangeVideoFrame(g, width, height, { timestamp: Math.round((k * 1e6) / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(video, { keyFrame: k % keyEvery === 0 });
      video.close();
      options.onProgress?.(k + 1, schedule.count);
      while (encoder.encodeQueueSize > ENCODER_QUEUE_LIMIT) await yieldToPage(1);
      await yieldToPage(0);
    }
    await encoder.flush();
    if (failure !== null) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    picture?.close();
  }
  return new Blob([writer.finish() as Uint8Array<ArrayBuffer>], { type: 'video/mp4' });
}
