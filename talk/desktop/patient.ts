const ANSWER_MS = 60_000;
const UPLOAD_MS = 10 * 60_000;

export async function patient(url: string, init: RequestInit, answer = ANSWER_MS): Promise<Response> {
  const stop = new AbortController();
  const end = () => stop.abort(init.signal!.reason);
  if (init.signal?.aborted) end();
  init.signal?.addEventListener('abort', end, { once: true });
  let timer: NodeJS.Timeout;
  const waitAgain = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error('the server did not answer in time')), ms);
    timer.unref();
  };
  const done = () => {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', end);
  };
  waitAgain(init.body ? UPLOAD_MS : answer);
  try {
    const response = await fetch(url, { ...init, signal: stop.signal });
    waitAgain(answer);
    const watched = new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, to) => {
        waitAgain(answer);
        to.enqueue(chunk);
      },
      flush: done,
    });
    return new Response(response.body?.pipeThrough(watched) ?? null, response);
  } catch (e) {
    done();
    throw e;
  }
}
