import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { join } from 'node:path';

const headersOf = (text) => text.split('\r\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]);

export async function github(t, { GIT, remotes, env }, { token = null, repositories = [], certificate } = {}) {
  const asked = [];
  const state = { stalled: false };
  const answer = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    asked.push([url.pathname + url.search, req.headers.authorization ?? null]);
    if (state.stalled || url.pathname.startsWith('/ann/silent')) return;
    if (url.pathname === '/user/repos') {
      const [page, size] = ['page', 'per_page'].map((name) => Number(url.searchParams.get(name)));
      res.writeHead(req.headers.authorization === `Bearer ${token}` ? 200 : 401, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify(repositories.slice((page - 1) * size, page * size)));
    }
    if (token && req.headers.authorization !== `basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' });
      return void res.end();
    }
    const run = spawn(GIT, ['http-backend'], {
      env: {
        ...env,
        GIT_PROJECT_ROOT: remotes,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        HTTP_GIT_PROTOCOL: req.headers['git-protocol'] ?? '',
        REMOTE_USER: 'ann',
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    req.pipe(run.stdin);
    const parts = [];
    run.stdout.on('data', (part) => parts.push(part));
    await once(run, 'close');
    const sent = Buffer.concat(parts);
    const end = sent.indexOf('\r\n\r\n');
    const headers = new Map(headersOf(sent.subarray(0, end).toString()));
    const status = Number(headers.get('Status')?.slice(0, 3) ?? 200);
    headers.delete('Status');
    res.writeHead(status, Object.fromEntries(headers));
    res.end(sent.subarray(end + 4));
  };
  const server = certificate ? createSecureServer(certificate, answer) : createServer(answer);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `${certificate ? 'https' : 'http'}://127.0.0.1:${server.address().port}`;
  return { url, asked, state, path: (repo) => join(remotes, `${repo}.git`) };
}
