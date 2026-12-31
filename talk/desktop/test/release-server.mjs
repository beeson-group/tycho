import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';

export async function serveRelease(version, files) {
  const requests = [];
  const server = createServer((request, answer) => {
    const [, place] = request.url.split('/');
    const name = request.url.split('?')[0].split('/').at(-1);
    requests.push({ place, name, url: request.url, headers: request.headers });
    answer.setHeader('set-cookie', [`_octo=${place}; path=/; max-age=31536000`, 'logged_in=no; path=/; max-age=31536000']);
    const file = files[name];
    if (file === undefined || (place === 'download' && request.url !== `/download/v${version}/${name}`)) answer.writeHead(404).end('Not Found');
    else if (place === 'latest') answer.writeHead(302, { location: `/download/v${version}/${name}` }).end();
    else if (place === 'download') answer.writeHead(302, { location: `/files/${name}?signature=1` }).end();
    else if (typeof file === 'function') file(answer);
    else if (file.path) createReadStream(file.path).pipe(answer.writeHead(200, { 'content-length': statSync(file.path).size }));
    else answer.end(file);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    releases: `http://127.0.0.1:${server.address().port}`,
    requests,
    asked: () => requests.map(({ place, name }) => `${place}/${name}`),
    close: () => (server.close(), server.closeAllConnections()),
  };
}

export const throughRedirects = (name, from = 'download') => [...new Set([from, 'download']), 'files'].map((place) => `${place}/${name}`);
