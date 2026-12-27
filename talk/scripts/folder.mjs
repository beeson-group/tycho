import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { insideOf } from './figures.mjs';
import { refuse, sendFile } from './webdriver.mjs';

const ABOVE = join(import.meta.dirname, '..');
const THEME = existsSync(join(ABOVE, 'beeson.css')) ? ABOVE : join(ABOVE, 'theme');
const OWN = realpathSync.native(join(THEME, '..'));
const PART = 1024 * 1024;

const isThere = (path) => {
  try {
    return Boolean(lstatSync(path));
  } catch {
    return false;
  }
};
const folderOf = (deck) => realpathSync.native(dirname(resolve(deck)));
const isTalk = (dir) => ['index.html', 'theme/beeson.css'].every((name) => existsSync(join(dir, name)));

export function talkOf(deck) {
  const dir = folderOf(deck);
  if (existsSync(join(OWN, 'index.html')) && insideOf(OWN, relative(OWN, dir))) return OWN;
  for (let at = dir; at !== dirname(at) && !basename(at).startsWith('.'); at = dirname(at)) if (isTalk(at)) return at;
  return dir;
}

export function placeOf(deck, path) {
  const talk = talkOf(deck);
  let place = talk;
  for (const name of relative(talk, join(folderOf(deck), path)).split(sep)) {
    const next = join(place, name);
    const real = insideOf(talk, relative(talk, next));
    if (!real && (name.startsWith('.') || isThere(next))) return null;
    place = real ?? next;
  }
  return place;
}

const readFromDisk = ({ 'sec-fetch-mode': mode, 'sec-fetch-dest': kind }) => kind === 'font' || !['cors', 'same-origin'].includes(mode);

export async function serveTalk(deck) {
  if (!existsSync(deck)) throw new Error(`${deck} is not found`);
  const own = resolve(deck);
  const origin = `http://${randomBytes(16).toString('hex')}.localhost`;
  const placed = (path) => (path === own ? own : placeOf(deck, relative(dirname(own), path)) ?? insideOf(THEME, relative(THEME, path)));
  const fileOf = (address) => {
    const url = new URL(address);
    return url.origin === origin ? placed(fileURLToPath(`file://${url.pathname}`)) : null;
  };
  const server = createServer(async (request, response) => {
    try {
      const file = fileOf(request.url);
      if (request.url === `${origin}/favicon.ico`) response.writeHead(204).end();
      else if (!file) response.writeHead(403, 'outside the talk folder or hidden').end();
      else if (!readFromDisk(request.headers)) response.writeHead(403, 'not read in a deck that is opened from the disk').end();
      else await sendFile(request, response.setHeader('Cache-Control', 'no-store'), file, PART);
    } catch {
      refuse(response, 404);
    }
  });
  server.on('connect', (request, socket) => socket.on('error', () => {}).end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  server.on('upgrade', (request, socket) => socket.destroy());
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  server.unref();
  return {
    proxy: `http://127.0.0.1:${server.address().port}`,
    url: `${origin}${pathToFileURL(own).pathname}`,
    placed,
    fileOf,
    named: (text) => text.replaceAll(origin, 'file://'),
  };
}
