import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { ENGINE_FOLDER } from '../../src/layout.mjs';
import { MIME } from '../../src/mime.mjs';
import { openProject } from '../../theme/edit.mjs';

export async function managed(t, deck, { before = async () => {}, files = {}, cached = true, people = {}, engine = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slides-managed-'));
  const file = join(root, 'index.html');
  writeFileSync(file, deck);
  const session = openProject({ root, managed: true, overlays: { theme: resolve('theme'), brand: resolve('brand') }, liveShow: resolve('theme/live-show.js'), themeFingerprint: 'a1b2c3d4e5f6', ...(engine && { engine: `/engine/${engine}` }) });
  const asked = [];
  const serve = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const at = req.url.indexOf('?');
    const path = at < 0 ? req.url : req.url.slice(0, at);
    if (path === '/favicon.ico') return res.writeHead(204).end();
    const [, id] = /^\/[ps]\/([^/]+)\//.exec(path) ?? [];
    const rest = path.replace(/^\/[ps]\/[^/]+\//, '');
    asked.push(rest);
    await before(rest, res);
    if (!cached) res.setHeader('Cache-Control', 'no-store');
    if (files[rest]) return res.writeHead(200, { 'Content-Type': MIME[extname(rest)] ?? 'application/octet-stream' }).end(files[rest]);
    if (rest.startsWith('/engine/')) return res.writeHead(200, { 'Content-Type': MIME[extname(rest)] ?? 'application/octet-stream' }).end(readFileSync(join(resolve(ENGINE_FOLDER), rest.slice('/engine/'.length))));
    const role = path.startsWith('/s/') ? 'show' : 'owner';
    const request = { method: req.method, path, query: at < 0 ? '' : req.url.slice(at + 1), headers: req.headers, body: Buffer.concat(chunks), direct: true };
    const { status, headers, body } = await session.handle(request, rest, { userId: role, name: 'Ann', ...people[id], role, direct: true });
    res.writeHead(status, cached ? headers : { ...headers, 'Cache-Control': 'no-store' });
    res.end(body === undefined ? undefined : typeof body === 'object' && !Buffer.isBuffer(body) ? readFileSync(body.file).subarray(body.start, body.end + 1) : body);
  };
  const server = createServer((req, res) =>
    serve(req, res).catch((e) => {
      if (!req.socket.destroyed) throw e;
    }),
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await session.close();
    rmSync(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { file, asked, session, read: () => readFileSync(file, 'utf8'), editAs: (id) => `${base}/p/${id}/index.html?edit&session`, edit: `${base}/p/1/index.html?edit&session`, show: `${base}/s/1/index.html` };
}
