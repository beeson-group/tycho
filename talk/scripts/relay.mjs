import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULTS = {
  bodyBytes: 16 * 1024 * 1024,
  answerBytes: 64 * 1024 * 1024,
  waiting: 256,
  sessions: 64,
  idleMs: 90_000,
  guestMs: 60_000,
  pullMs: 25_000,
  pullsPerSession: 8,
  batchCount: 32,
  batchBytes: 24 * 1024 * 1024,
  pathBytes: 8192,
  headers: 64,
  memoryBytes: 256 * 1024 * 1024,
  sessionShare: 1 / 4,
  reserveBytes: 4 * 1024 * 1024,
  smallBytes: 64 * 1024,
  endedSessions: 256,
  endedMs: 24 * 60 * 60 * 1000,
  endedBytes: 1024,
  connections: 2048,
  sessionHosts: false,
};

const KEY = /^[A-Za-z0-9_-]{22,128}$/;
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade', 'host', 'content-length']);
const PRIVATE = new Set(['authorization', 'cookie', 'set-cookie', 'forwarded', 'service-worker-allowed', 'clear-site-data']);
const ANSWER = new Set([
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-range',
  'content-security-policy',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'location',
  'retry-after',
  'vary',
  'x-content-type-options',
  'x-edit-command',
  'x-session-version',
  'x-slides-managed',
  'x-slides-role',
]);

const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(digest(a), digest(b));
const labelOf = (key) => digest(key).toString('hex').slice(0, 32);
const firstLabel = (host) => /^[^.:]*/.exec(String(host ?? '').toLowerCase())[0];

function forwardable(headers, max) {
  const named = new Set(String(headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim()));
  const out = {};
  let count = 0;
  for (const [name, value] of Object.entries(headers)) {
    const k = name.toLowerCase();
    if (HOP.has(k) || PRIVATE.has(k) || named.has(k) || k.startsWith('x-relay-') || k.startsWith('x-forwarded-')) continue;
    if (typeof value !== 'string' && !Array.isArray(value)) continue;
    if (++count > max) break;
    out[k] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

function answerable(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    const k = name.toLowerCase();
    if (ANSWER.has(k) && typeof value === 'string' && !/[\r\n]/.test(value)) out[k] = value;
  }
  return out;
}

const DRAIN = 64 * 1024 * 1024;
function bodyOf(req, max, take = () => true) {
  return new Promise((done, fail) => {
    const chunks = [];
    let length = 0;
    let refusal;
    const stop = (value) => {
      refusal = value;
      req.off('data', onData);
      let dropped = 0;
      req.on('data', (c) => {
        dropped += c.length;
        if (dropped > DRAIN) req.destroy();
      });
    };
    const onData = (chunk) => {
      length += chunk.length;
      if (length > max) return stop(null);
      if (!take(chunk.length)) return stop('busy');
      chunks.push(chunk);
    };
    if (Number(req.headers['content-length'] ?? 0) > max) stop(null);
    else if (!take(0)) stop('busy');
    else req.on('data', onData);
    req.once('end', () => done(refusal === undefined ? Buffer.concat(chunks) : refusal));
    req.once('error', fail);
    req.once('close', () => fail(new Error('the request was aborted')));
  });
}

const NOT_RUNNING = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not running</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 32px 16px; max-width: 32em">
<p>This session is not running. If the host stopped the edit command, this link works again once the host starts it. If the host ended the session, ask the host for the new link.</p>
</body>
</html>
`;

const PIECE = 64 * 1024;
function answer(res, status, body = '', headers = {}) {
  if (res.headersSent || res.destroyed) return;
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const type = Buffer.isBuffer(body) || typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json';
  const all = { 'content-type': type, 'cache-control': 'no-store' };
  for (const [k, v] of Object.entries(headers)) all[k.toLowerCase()] = v;
  all['content-length'] = String(bytes.length);
  res.writeHead(status, all);
  let at = 0;
  const next = () => {
    if (res.destroyed) return;
    const piece = bytes.subarray(at, at + PIECE);
    at += piece.length;
    if (at < bytes.length) res.write(piece, next);
    else res.end(piece);
  };
  next();
}

export async function startRelay({ port = 0, host, secret, ...options } = {}) {
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('the secret of the relay must have 16 or more characters');
  const limits = { ...DEFAULTS, ...options };
  const sessions = new Map();
  const ended = new Map();
  let held = 0;

  function fits(session, sofar, n, declared = 0) {
    const reserve = Math.max(sofar + n, declared) <= limits.smallBytes ? limits.reserveBytes : 0;
    if (held + n > limits.memoryBytes - limits.reserveBytes + reserve) return false;
    return session.held + n <= limits.memoryBytes * limits.sessionShare + reserve;
  }
  function hold(session, n) {
    held += n;
    session.held += n;
  }

  function drop(key) {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    for (const pull of session.pulls) pull.done([]);
    for (const entry of session.pending.values()) entry.finish(502, 'the edit command left the session');
  }

  function deliver(session) {
    while (session.pulls.length && session.queue.length) {
      const pull = session.pulls.shift();
      const batch = [];
      let bytes = 0;
      while (session.queue.length && batch.length < limits.batchCount && (batch.length === 0 || bytes + session.queue[0].body.length <= limits.batchBytes)) {
        const item = session.queue.shift();
        bytes += item.body.length;
        batch.push(item);
      }
      pull.done(batch);
    }
  }

  function authorized(req, session) {
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('Bearer ') || !same(auth.slice(7), secret)) return false;
    return !session || same(req.headers['x-relay-token'], session.token);
  }

  async function hostRequest(req, res, parts) {
    const [key, action, id] = parts;
    if (!KEY.test(key ?? '')) return answer(res, 400, 'the key must be 22 to 128 characters of base64url');
    const session = sessions.get(key);
    if (action === undefined && req.method === 'POST') {
      if (!authorized(req, null)) return answer(res, 401, 'wrong secret');
      if (!session && sessions.size >= limits.sessions) return answer(res, 503, 'the relay has too many sessions');
      if (session && !same(req.headers['x-relay-token'], session.token)) return answer(res, 409, 'this session is already shared by another edit command');
      const token = randomBytes(16).toString('base64url');
      ended.delete(key);
      if (session) session.token = token;
      else sessions.set(key, { token, queue: [], pending: new Map(), pulls: [], lastPull: Date.now(), held: 0 });
      return answer(res, 200, limits.sessionHosts ? { token, label: labelOf(key) } : { token });
    }
    if (!authorized(req, null)) return answer(res, 401, 'wrong secret');
    if (!session) return answer(res, 404, 'no session of this key');
    if (!authorized(req, session)) return answer(res, 401, 'wrong token');
    if (action === undefined && req.method === 'DELETE') {
      const body = await bodyOf(req, limits.endedBytes);
      drop(key);
      if (body === null) return answer(res, 413, 'the record of the end is larger than the limit of the relay');
      if (body.length) {
        let record;
        try {
          record = JSON.parse(body.toString('utf8'));
        } catch {}
        if (!record || typeof record !== 'object' || Array.isArray(record)) return answer(res, 400, 'the record of the end must be a JSON object');
        ended.set(key, { record: body, at: Date.now() });
        for (const k of ended.keys()) if (ended.size > limits.endedSessions) ended.delete(k);
      }
      return answer(res, 200, {});
    }
    if (action === 'pull' && req.method === 'POST' && id === undefined) {
      session.lastPull = Date.now();
      if (session.pulls.length >= limits.pullsPerSession) return answer(res, 429, 'too many pulls');
      const pull = {
        done: (batch) => {
          clearTimeout(pull.timer);
          session.pulls = session.pulls.filter((p) => p !== pull);
          session.lastPull = Date.now();
          answer(res, 200, batch.map(({ id, method, path, query, headers, body }) => ({ id, method, path, query, headers, body: body.toString('base64') })));
        },
        timer: setTimeout(() => pull.done([]), limits.pullMs),
      };
      res.on('close', () => {
        if (session.pulls.includes(pull)) {
          clearTimeout(pull.timer);
          session.pulls = session.pulls.filter((p) => p !== pull);
          session.lastPull = Date.now();
        }
      });
      session.pulls.push(pull);
      return deliver(session);
    }
    if (action === 'push' && req.method === 'POST' && typeof id === 'string') {
      if (!session.pending.has(id)) return answer(res, 404, 'no request of this id, it may have timed out');
      const declared = Math.min(Number(req.headers['content-length']) || 0, limits.answerBytes);
      let reserved = 0;
      let read = 0;
      let body;
      try {
        body = await bodyOf(req, limits.answerBytes, (n) => {
          read += n;
          const more = Math.max(read, declared) - reserved;
          if (more <= 0) return true;
          if (!fits(session, reserved, more, declared)) return false;
          hold(session, more);
          reserved += more;
          return true;
        });
      } finally {
        hold(session, -reserved);
      }
      if (body === 'busy') {
        session.pending.get(id)?.finish(503, 'the relay is busy', { 'retry-after': '1' });
        return answer(res, 503, 'the relay is busy');
      }
      if (!body) return answer(res, 413, 'the answer is larger than the limit of the relay');
      const entry = session.pending.get(id);
      if (!entry) return answer(res, 404, 'no request of this id, it may have timed out');
      const status = Number(req.headers['x-relay-status']);
      let headers = {};
      try {
        const raw = String(req.headers['x-relay-headers'] ?? '{}');
        const parsed = raw.length <= 16384 ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) headers = answerable(parsed);
      } catch {}
      if (Number.isInteger(status) && status >= 200 && status <= 599) entry.finish(status, body, headers);
      else entry.finish(502, 'the edit command gave a malformed answer');
      return answer(res, 204);
    }
    return answer(res, 405, 'not a request of the relay protocol');
  }

  async function guestRequest(req, res, url) {
    const q = url.indexOf('?');
    const path = q < 0 ? url : url.slice(0, q);
    const key = path.split('/')[1] ?? '';
    if (!KEY.test(key) || !path.startsWith(`/${key}/`)) return answer(res, 404, 'not found');
    if (limits.sessionHosts && firstLabel(req.headers.host) !== labelOf(key))
      return answer(res, 421, 'this session is served at an address of its own, open the link that the host sent');
    const session = sessions.get(key);
    if (!session) {
      const end = ended.get(key);
      if (end && Date.now() - end.at > limits.endedMs) ended.delete(key);
      else if (end && path.startsWith(`/${key}/.session/`)) return answer(res, 410, end.record, { 'content-type': 'application/json' });
      if (req.method === 'GET' && String(req.headers.accept ?? '').includes('text/html')) return answer(res, 502, NOT_RUNNING, { 'content-type': 'text/html; charset=utf-8' });
      return answer(res, 502, 'no edit command is registered for this session');
    }
    if (session.pending.size >= limits.waiting) return answer(res, 503, 'the session has too many waiting requests');
    const declared = Number(req.headers['content-length'] ?? 0);
    if (!fits(session, 0, Math.min(declared, limits.bodyBytes), declared)) {
      await bodyOf(req, limits.bodyBytes, () => false);
      return answer(res, 503, 'the relay is busy', { Connection: 'close' });
    }
    const id = randomBytes(9).toString('base64url');
    const entry = {
      bytes: 0,
      release: () => {
        hold(session, -entry.bytes);
        entry.bytes = 0;
      },
      finish: (status, body, headers = {}) => {
        clearTimeout(entry.timer);
        entry.release();
        session.pending.delete(id);
        session.queue = session.queue.filter((item) => item.id !== id);
        if (res.destroyed || res.writableEnded) return;
        const size = Buffer.isBuffer(body) ? body.length : 0;
        hold(session, size);
        res.once('close', () => hold(session, -size));
        res.setTimeout(limits.guestMs, () => res.destroy());
        answer(res, status, body, headers);
      },
      timer: null,
    };
    session.pending.set(id, entry);
    res.on('close', () => {
      if (session.pending.get(id) === entry) {
        clearTimeout(entry.timer);
        entry.release();
        session.pending.delete(id);
        session.queue = session.queue.filter((item) => item.id !== id);
      }
    });
    const body = await bodyOf(req, limits.bodyBytes, (n) => {
      if (session.pending.get(id) !== entry || !fits(session, entry.bytes, n, declared)) return false;
      hold(session, n);
      entry.bytes += n;
      return true;
    });
    if (session.pending.get(id) !== entry || sessions.get(key) !== session) return;
    if (body === 'busy') return entry.finish(503, 'the relay is busy', { Connection: 'close' });
    if (!body) return entry.finish(413, 'the body is larger than the limit of the relay', { Connection: 'close' });
    session.queue.push({ id, method: req.method, path, query: q < 0 ? '' : url.slice(q + 1), headers: forwardable(req.headers, limits.headers), body });
    entry.timer = setTimeout(() => entry.finish(504, 'the edit command did not answer in time'), limits.guestMs);
    deliver(session);
  }

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.length > limits.pathBytes || !url.startsWith('/')) return answer(res, 414, 'the path is too long');
    if (url === '/' && (req.method === 'GET' || req.method === 'HEAD')) return answer(res, 200, 'relay');
    const handler = url.startsWith('/host/') ? hostRequest(req, res, url.split('?')[0].slice('/host/'.length).split('/')) : guestRequest(req, res, url);
    handler.catch(() => answer(res, 500, 'the relay failed'));
  });
  server.headersTimeout = 10_000;
  server.maxConnections = limits.connections;
  server.requestTimeout = Math.max(limits.guestMs, limits.pullMs) + 15_000;

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, session] of sessions) if (session.pulls.length === 0 && now - session.lastPull > limits.idleMs) drop(key);
    for (const [key, end] of ended) if (now - end.at > limits.endedMs) ended.delete(key);
  }, Math.max(50, Math.min(5000, limits.idleMs / 3)));

  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, host, done);
  });
  const address = server.address();
  return {
    port: address.port,
    url: `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`,
    sessions: () => sessions.size,
    held: () => held,
    pulled: () => [...sessions.values()].reduce((n, s) => n + s.pending.size - s.queue.length, 0),
    close: () =>
      new Promise((done) => {
        clearInterval(sweeper);
        for (const key of [...sessions.keys()]) drop(key);
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const port = Number(option('--port') ?? 8787);
  const file = option('--secret-file');
  let secret = process.env.TYCHO_TALK_RELAY_SECRET ?? process.env.SLIDES_RELAY_SECRET;
  if (file !== undefined) {
    try {
      secret = readFileSync(file, 'utf8').trim();
    } catch (e) {
      process.stderr.write(`The secret file ${file} cannot be read: ${e.message}\n`);
      process.exit(1);
    }
  }
  if (!secret || secret.length < 16) {
    process.stderr.write('Set the secret of the group, of 16 or more characters, in TYCHO_TALK_RELAY_SECRET or in the file of --secret-file.\n');
    process.exit(1);
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write('usage: node scripts/relay.mjs --port N [--host ADDRESS] [--secret-file PATH] [--session-hosts]\n');
    process.exit(2);
  }
  const sessionHosts = args.includes('--session-hosts') || process.env.TYCHO_TALK_RELAY_SESSION_HOSTS === '1';
  const relay = await startRelay({ port, host: option('--host'), secret, sessionHosts });
  process.stdout.write(`relay listening on port ${relay.port}\n`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => relay.close().then(() => process.exit(0)));
}
