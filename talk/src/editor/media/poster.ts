const TIMEOUT = 60000;
const LONGEST_FRAME = 0.25;
const SAME_FRAME_WAIT = 500;

function told<T>(video: HTMLVideoElement, listen: (done: (value: T) => void) => void): Promise<T> {
  return new Promise((done, fail) => {
    let timer = 0;
    const finish = (settle: () => void) => {
      window.clearTimeout(timer);
      video.removeEventListener('error', bad);
      settle();
    };
    const bad = () => finish(() => fail(new Error('your browser cannot play this video')));
    const late = () => (document.hidden ? limit() : finish(() => fail(new Error('the video did not load in time'))));
    const limit = () => void (timer = window.setTimeout(late, TIMEOUT));
    limit();
    video.addEventListener('error', bad);
    listen((value) => finish(() => done(value)));
  });
}

const loaded = (video: HTMLVideoElement, event: string): Promise<Event> => told(video, (done) => video.addEventListener(event, done, { once: true }));

function nextFrame(video: HTMLVideoElement): Promise<number> {
  const frame = told<number>(video, (done) => video.requestVideoFrameCallback((_, { mediaTime }) => done(mediaTime)));
  frame.catch(() => {});
  return frame;
}

const seekable = (video: HTMLVideoElement, s: number): boolean =>
  [...Array(video.seekable.length).keys()].some((i) => video.seekable.start(i) <= s && s <= video.seekable.end(i));

async function opened(video: HTMLVideoElement): Promise<number> {
  const frame = nextFrame(video);
  await loaded(video, 'loadeddata');
  if (!video.videoWidth || !video.videoHeight) throw new Error('the video does not have a frame');
  return frame;
}

async function seekTo(video: HTMLVideoElement, s: number, displayed: number): Promise<void> {
  const frame = nextFrame(video);
  const seeked = loaded(video, 'seeked');
  video.currentTime = s;
  await seeked;
  const sameFrame = Math.abs(s - displayed) < LONGEST_FRAME ? new Promise((done) => setTimeout(done, SAME_FRAME_WAIT)) : null;
  await (sameFrame ? Promise.race([frame, sameFrame]) : frame);
}

export async function firstFrame(url: string, time = 0): Promise<Blob> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  let copy: string | null = null;
  try {
    video.src = url;
    let displayed = await opened(video);
    const at = Number.isFinite(video.duration) ? Math.max(0, Math.min(time, video.duration - 0.001)) : 0;
    if (at > 0 && !seekable(video, at) && !url.startsWith('blob:')) {
      copy = URL.createObjectURL(await (await fetch(url)).blob());
      video.src = copy;
      displayed = await opened(video);
    }
    if (at > 0) await seekTo(video, at, displayed);
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    let blob: Blob | null;
    try {
      blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    } catch {
      throw new Error('the frames of this video cannot be read by the page. Serve the deck from a web server to capture its poster');
    }
    if (!blob) throw new Error('the poster could not be made');
    return blob;
  } finally {
    video.removeAttribute('src');
    video.load();
    if (copy) URL.revokeObjectURL(copy);
  }
}
