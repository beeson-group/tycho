import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename } from 'node:path';

export async function serveRelease(filesAt) {
  const requests = [];
  let files = {};
  const server = createServer((request, answer) => {
    const { pathname, search } = new URL(request.url, 'http://127.0.0.1');
    const name = basename(pathname);
    const place = pathname.split('/')[1];
    requests.push({ place, name, search, headers: request.headers });
    if (!(name in files)) return answer.writeHead(404).end('Not Found');
    if (place === 'latest') return answer.writeHead(302, { location: `/download/${name}` }).end();
    if (place === 'download') return answer.writeHead(302, { location: `/files/${name}?signature=1` }).end();
    const file = files[name];
    if (typeof file === 'string') return answer.writeHead(200, { 'content-type': 'application/octet-stream' }).end(file);
    answer.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': statSync(file.path).size });
    createReadStream(file.path).pipe(answer);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  files = filesAt(`${origin}/download`);
  return { address: `${origin}/latest`, requests, close: () => server.close() };
}
