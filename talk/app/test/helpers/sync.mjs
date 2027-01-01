import { spawn } from 'node:child_process';
import fs, { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../../server/config.ts';
import { startAppServer } from '../../server/http.ts';
import { diff } from '../../../src/session/patch.ts';
import { parseVersion } from '../../../src/session/protocol.ts';
import { PersonKey, randomBytes, toBase64Url } from '../../../src/sync/seal.ts';
import { SyncAccount, SyncTalk } from '../../../src/sync/talk.ts';

export const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');
const APP = { id: 'desktop-app', secret: 'desktop-secret' };
const SCOPES = ['read:org', 'read:user', 'user:email'];

const PARAGRAPHS = 6;
export const DECK = `<!doctype html>\n<html>\n<head></head>\n<body>\n${Array.from({ length: PARAGRAPHS }, (_, i) => `<section>\n  <h2>Slide ${i}</h2>\n  <p>Words of slide ${i}.</p>\n</section>\n`).join('')}</body>\n</html>\n`;

export async function fakeGithub(t) {
  const people = new Map();
  const asked = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    asked.push(`${req.method} ${req.url}`);
    const answer = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && req.url === `/applications/${APP.id}/token`) {
      const basic = `Basic ${Buffer.from(`${APP.id}:${APP.secret}`).toString('base64')}`;
      const person = people.get(JSON.parse(body).access_token);
      if (req.headers.authorization !== basic) return answer(401, { message: 'Bad credentials' });
      if (!person || person.app !== APP.id) return answer(404, { message: 'Not Found' });
      if (person.down) return answer(503, { message: 'Service Unavailable' });
      return answer(200, { scopes: person.scopes, app: { client_id: APP.id }, user: { id: person.id, login: person.login } });
    }
    const person = people.get(req.headers.authorization?.replace('Bearer ', ''));
    if (!person) return answer(401, { message: 'Bad credentials' });
    const { id, login, name, email, emails } = person;
    if (req.url === '/user') return answer(200, { id, login, name, email, avatar_url: `https://avatars.example/${id}` });
    if (req.url === '/user/emails') return answer(200, emails);
    answer(404, { message: 'Not Found' });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    asked,
    token(login, extra = {}) {
      const token = `gho_${login}${people.size}`;
      const id = [...people.values()].find((p) => p.login === login)?.id ?? 1000 + people.size;
      people.set(token, { id, login, name: `${login} Example`, email: `${login}@example.org`, emails: [], scopes: SCOPES, app: APP.id, ...extra });
      return token;
    },
  };
}

export async function syncServer(t, extra = {}, { start = startAppServer, ...options } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tycho-talk-sync-'));
  const github = await fakeGithub(t);
  const config = (port) =>
    loadConfig(
      {},
      {
        host: '127.0.0.1',
        port,
        dataDir: join(root, 'data'),
        repoRoot: REPO_ROOT,
        devAuth: true,
        secureCookies: false,
        githubApiBase: github.url,
        githubDesktopClientId: APP.id,
        githubDesktopClientSecret: APP.secret,
        ...extra,
      },
    );
  let app = await start(config(0), { log: () => {}, ...options });
  const { port } = app;
  const server = {
    root,
    github,
    dir: join(root, 'data', 'sync'),
    url: `http://127.0.0.1:${port}`,
    purge: () => app.sync.purge(),
    stop: async () => {
      await app?.close();
      app = null;
    },
    start: async () => {
      app = await start(config(port), { log: () => {}, ...options });
    },
    copy: async () => {
      await server.stop();
      const to = mkdtempSync(join(root, 'copy-'));
      cpSync(server.dir, to, { recursive: true });
      await server.start();
      return to;
    },
    putBack: async (copy) => {
      await server.stop();
      rmSync(server.dir, { recursive: true });
      cpSync(copy, server.dir, { recursive: true });
      await server.start();
    },
    person: (login, options = {}) => signedIn(server.url, github, login, options),
  };
  t.after(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  return server;
}

export const bytes = (text) => new TextEncoder().encode(text);
export const textOf = (data) => new TextDecoder().decode(data);
export const code = (status, name) => (e) => e.status === status && e.code === name;
export const count = (text, words) => text.split(words).length - 1;

export function rows(server, sql, ...values) {
  const database = new DatabaseSync(join(server.dir, 'sync.sqlite'));
  try {
    return database.prepare(sql).all(...values);
  } finally {
    database.close();
  }
}

export function connection() {
  const link = {
    lost: null,
    asked: [],
    fetch: async (url, init) => {
      link.asked.push(`${init.method} ${new URL(url).pathname.split('/').slice(5).join('/')}`);
      const answer = await fetch(url, init);
      if (link.lost?.test(`${init.method} ${url}`)) throw new TypeError('fetch failed');
      return answer;
    },
  };
  return link;
}

async function patientFetch(...request) {
  for (let i = 0; ; i++) {
    try {
      return await fetch(...request);
    } catch (e) {
      if (i === 5) throw e;
    }
  }
}

export async function signedIn(url, github, login, { app = { SyncAccount, PersonKey }, ...options } = {}) {
  const session = await SyncAccount.signIn(url, github.token(login));
  const account = new app.SyncAccount({ url, session, key: await app.PersonKey.make(), fetch: patientFetch, ...options });
  await account.publish();
  return account;
}

export const env = (root, github) => ({
  PATH: process.env.PATH,
  TYCHO_TALK_DATA_DIR: join(root, 'data'),
  TYCHO_TALK_DEV_AUTH: '1',
  TYCHO_TALK_GITHUB_API_BASE: github.url,
  TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID: APP.id,
  TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET: APP.secret,
});

export async function childServer(t) {
  const root = mkdtempSync(join(tmpdir(), 'tycho-talk-killed-'));
  const data = join(root, 'data');
  const held = join(root, 'held');
  const holding = `data:text/javascript,import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const { fsync } = fs;
    fs.fsync = (...flush) => fs.existsSync(${JSON.stringify(held)}) || fsync(...flush);
    syncBuiltinESMExports();`;
  const github = await fakeGithub(t);
  let child = null;
  const server = {
    github,
    url: '',
    dir: join(data, 'sync'),
    hold: () => writeFileSync(held, ''),
    copy: () => cpSync(data, join(root, 'copy'), { recursive: true }),
    putBack: () => {
      for (const path of [data, held]) rmSync(path, { recursive: true, force: true });
      cpSync(join(root, 'copy'), data, { recursive: true });
    },
    start: async () => {
      child = spawn(process.execPath, ['--experimental-strip-types', '--import', holding, join(REPO_ROOT, 'app', 'server', 'main.ts')], {
        env: { ...env(root, github), TYCHO_TALK_PORT: server.url && new URL(server.url).port },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      server.url = await new Promise((done, fail) => {
        let said = '';
        child.once('exit', () => fail(new Error(said)));
        child.stderr.on('data', (piece) => {
          const found = /listening on (http:\S+)/.exec((said += piece));
          if (found) done(found[1]);
        });
      });
    },
    kill: async () => {
      if (!child || child.exitCode !== null || child.signalCode) return;
      const gone = new Promise((done) => child.once('exit', done));
      child.kill('SIGKILL');
      await gone;
    },
  };
  t.after(async () => {
    await server.kill();
    rmSync(root, { recursive: true, force: true });
  });
  await server.start();
  return server;
}

export function heldFlushes(t) {
  const { fsync } = fs;
  const waiting = [];
  const use = (flush) => {
    fs.fsync = flush;
    syncBuiltinESMExports();
  };
  const release = () => {
    use(fsync);
    for (const flush of waiting.splice(0)) fsync(...flush);
  };
  t.after(release);
  return {
    waiting,
    release,
    hold: () => use((...flush) => waiting.push(flush)),
    fail: () => use((file, done) => done(new Error('the disk does not answer'))),
  };
}

export const until = async (done) => {
  while (!done()) await new Promise((next) => setTimeout(next, 5));
};

export const filesIn = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => ({ path, bytes: readFileSync(path) }));

export async function together(first, ...others) {
  const talk = await first.create(DECK);
  const talks = [talk];
  for (const person of others) {
    await talk.share(person.id, 'editor', person.key.publicKey);
    talks.push(await person.open(talk.id));
  }
  return talks;
}

export async function settle(...talks) {
  for (let round = 0; round < 40; round++) {
    for (const talk of talks) await talk.sync();
    if (talks.every((talk) => !talk.unsent && talk.version === talks[0].version)) return;
  }
  throw new Error('the devices did not come to one version');
}

export function writeWord(talk, r, word, slide = r.int(PARAGRAPHS)) {
  const { text } = talk;
  const at = text.indexOf('.</p>', text.indexOf(`<h2>Slide ${slide}</h2>`));
  const spaces = [at];
  for (let i = text.lastIndexOf(' ', at); i > text.lastIndexOf('<p>', at); i = text.lastIndexOf(' ', i - 1)) spaces.push(i);
  const place = r.chance(0.6) ? at : spaces[r.int(spaces.length)];
  edit(talk, `${text.slice(0, place)} ${word}${text.slice(place)}`);
}

export const edit = (talk, text) => talk.change(diff(talk.text, text));

let words = 0;
export const newWord = () => String.fromCodePoint(0x4e00 + words++);

export async function shared(t, options = {}) {
  const server = await syncServer(t);
  const [ann, ben] = [await server.person('ann', options.ann), await server.person('ben', options.ben)];
  const [first, second] = await together(ann, ben);
  await settle(first, second);
  return { server, ann, ben, first, second };
}

function cloned(value) {
  if (Array.isArray(value)) return value.map(cloned);
  if (value instanceof Map) return new Map([...value].map(cloned));
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
  return Object.assign(Object.create(Object.getPrototypeOf(value)), Object.fromEntries(Object.entries(value).map(([name, one]) => [name, cloned(one)])));
}

export const stateOf = ({ known, device, past, upto, sizes, own, sent }) => cloned({ known, device, past, upto, sizes, own, sent });

export const startedFrom = (talk, state = stateOf(talk), account = talk.account) => Object.assign(new SyncTalk(account, talk.key), cloned(state));

export const replaceWords = (talk, slide, words) => edit(talk, talk.text.replace(`Words of slide ${slide}`, words));

export const postChange = async (account, talk, content, client = toBase64Url(randomBytes(12))) => {
  const { n } = parseVersion(talk.version);
  await account.request(
    'POST',
    `talks/${talk.id}/changes?client=${client}&seq=1&base=${talk.version}`,
    await talk.key.seal(`change ${client} 1 ${n}`, bytes(JSON.stringify(content))),
  );
};

export async function appWith(t, changes) {
  const root = mkdtempSync(join(tmpdir(), 'tycho-talk-app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = { [REPO_ROOT]: 'src', [join(REPO_ROOT, 'app')]: 'server' };
  for (const [from, copied] of Object.entries(own)) {
    const to = join(root, 'talk', from.slice(REPO_ROOT.length));
    mkdirSync(to, { recursive: true });
    cpSync(join(from, copied), join(to, copied), { recursive: true });
    for (const name of readdirSync(from)) if (name !== copied && name !== 'app') symlinkSync(join(from, name), join(to, name));
  }
  for (const [name, [from, to]] of Object.entries(changes)) {
    const path = join(root, 'talk', 'src', name);
    const text = readFileSync(path, 'utf8');
    if (text.split(from).length !== 2) throw new Error(`${from} is not found once in ${name}`);
    writeFileSync(path, text.replace(from, to));
  }
  const load = (path) => import(join(root, 'talk', path));
  const [{ SyncAccount }, { PersonKey }] = [await load('src/sync/talk.ts'), await load('src/sync/seal.ts')];
  return { SyncAccount, PersonKey, start: async (...options) => (await load('app/server/http.ts')).startAppServer(...options) };
}
