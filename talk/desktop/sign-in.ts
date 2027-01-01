import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { PersonKey } from '../src/sync/seal.ts';
import type { Registration } from './registration.ts';

export type Tokens = { gists: string; server: string };
type Listed = { id: string; public: boolean; created_at: string; files: Record<string, { content?: string; truncated?: boolean } | undefined> };

const HOST = '127.0.0.1';
const SCOPES = ['read:user', 'user:email', 'read:org'];
const GISTS = 'gist';
const FILE = 'tycho.talk.key.json';
const PAGE = 100;
const ANSWER_MS = 30_000;

const page = () => {
  const mark = readFileSync(join(import.meta.dirname, '..', 'brand', 'logo-84x84.webp')).toString('base64');
  const style = 'html{color-scheme:light dark;height:100%}body{display:grid;place-items:center;height:100%;margin:0}';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>tycho.talk</title><style>${style}</style><img src="data:image/webp;base64,${mark}" width="84" height="84" alt="tycho.talk">`;
};

const headers = (token: string) => ({ Accept: 'application/vnd.github+json', 'User-Agent': 'tycho-talk', Authorization: `Bearer ${token}` });
const limited = (init: RequestInit): RequestInit => ({ ...init, signal: AbortSignal.timeout(ANSWER_MS) });

async function answered<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to a request of the sign-in`);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

export async function tokensOf(registration: Registration, openBrowser: (url: string) => void, signal: AbortSignal): Promise<Tokens> {
  const { clientId, clientSecret, github } = registration;
  const visits: { url: URL; res: ServerResponse }[] = [];
  const listener = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Connection', 'close');
    const url = URL.canParse(req.url ?? '/', to) ? new URL(req.url ?? '/', to) : null;
    if (req.method !== 'GET' || state === null || url?.pathname !== '/' || url.searchParams.get('state') !== state) return void res.writeHead(400).end();
    state = null;
    visits.push({ url, res });
    listener.emit('visit');
  });
  let state: string | null = null;
  let to = '';

  const pageOf = (scopes: string[], verifier: string) => {
    state = randomBytes(24).toString('base64url');
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: to,
      scope: scopes.join(' '),
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return `${github}/login/oauth/authorize?${query}`;
  };

  const tokenOf = async (visit: URL, verifier: string) => {
    const code = visit.searchParams.get('code');
    if (!code) throw new Error(`GitHub did not sign the person in: ${visit.searchParams.get('error') ?? 'no code'}`);
    const response = await fetch(
      `${github}/login/oauth/access_token`,
      limited({
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'tycho-talk' },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: to, code_verifier: verifier }),
      }),
    );
    const { access_token: token, scope, error } = await answered<{ access_token?: string; scope?: string; error?: string }>(response);
    if (!token) throw new Error(`GitHub did not give a token: ${error ?? 'no token'}`);
    return { token, scopes: (scope ?? '').split(',') };
  };

  const ask = async (scopes: string[], show: (url: string) => void) => {
    const verifier = randomBytes(32).toString('base64url');
    const visited = once(listener, 'visit', { signal });
    show(pageOf(scopes, verifier));
    await visited;
    const { url, res } = visits.shift()!;
    try {
      return { ...(await tokenOf(url, verifier)), res };
    } catch (e) {
      finish(res);
      throw e;
    }
  };
  const finish = (res: ServerResponse) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page());

  let gists: string | undefined;
  try {
    listener.listen(0, HOST);
    await once(listener, 'listening', { signal });
    to = `http://${HOST}:${(listener.address() as AddressInfo).port}/`;
    const first = await ask([...SCOPES, GISTS], openBrowser);
    gists = first.token;
    const second = await ask(SCOPES, (url) => first.res.writeHead(302, { Location: url }).end());
    finish(second.res);
    if (second.scopes.includes(GISTS)) {
      await removeToken(registration, second.token);
      throw new Error('GitHub gave a token with the scope gist for the server');
    }
    return { gists, server: second.token };
  } catch (e) {
    if (gists) await removeToken(registration, gists);
    throw signal.aborted ? signal.reason : e;
  } finally {
    listener.close();
    listener.closeIdleConnections();
  }
}

export async function removeToken({ clientId, clientSecret, githubApi }: Registration, token: string): Promise<void> {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  await fetch(
    `${githubApi}/applications/${clientId}/token`,
    limited({ method: 'DELETE', headers: { ...headers(''), Authorization: `Basic ${basic}` }, body: JSON.stringify({ access_token: token }) }),
  ).catch(() => {});
}

export class KeyGists {
  private readonly api: string;
  private readonly token: string;

  constructor({ githubApi }: Registration, token: string) {
    this.api = githubApi;
    this.token = token;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return answered<T>(
      await fetch(`${this.api}${path}`, limited({ method, headers: headers(this.token), body: body === undefined ? undefined : JSON.stringify(body) })),
    );
  }

  async find(publicKey: string | null): Promise<PersonKey | null> {
    const listed: Listed[] = [];
    for (let page = 1; ; page++) {
      const gists = await this.request<Listed[]>('GET', `/gists?per_page=${PAGE}&page=${page}`);
      listed.push(...gists.filter((gist) => gist.files[FILE]));
      if (gists.length < PAGE) break;
    }
    for (const { id } of listed.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
      const { files } = await this.request<Listed>('GET', `/gists/${id}`);
      const key = await PersonKey.from(files[FILE]?.content ?? '').catch(() => null);
      if (key && (publicKey === null || key.publicKey === publicKey)) return key;
    }
    return null;
  }

  async add(key: PersonKey): Promise<string> {
    return (await this.request<Listed>('POST', '/gists', { public: false, files: { [FILE]: { content: key.text } } })).id;
  }

  remove(id: string): Promise<void> {
    return this.request('DELETE', `/gists/${id}`);
  }
}
