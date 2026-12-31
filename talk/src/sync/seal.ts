export type Bytes = Uint8Array<ArrayBuffer>;

const FORMAT = 1;
const NAME = `tycho.talk ${FORMAT}`;
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const SEAL_BYTES = 1 + IV_BYTES + TAG_BYTES;
const KEY_BYTES = 32;
const POINT_BYTES = 65;
const ID_BYTES = 16;
const ENCODE_AT_ONCE = 0x8000;
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class NewerFormat extends Error {}

export const utf8 = (text: string): Bytes => encoder.encode(text);
export const textOf = (bytes: Uint8Array): string => decoder.decode(bytes);

export const randomBytes = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

export const sumOf = async (bytes: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += ENCODE_AT_ONCE) binary += String.fromCharCode(...bytes.subarray(i, i + ENCODE_AT_ONCE));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Bytes {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function joined(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const hkdf = (secret: Bytes | ArrayBuffer): Promise<CryptoKey> => crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);

const derived = (purpose: string, bound: Uint8Array = new Uint8Array()): HkdfParams => ({
  name: 'HKDF',
  hash: 'SHA-256',
  salt: new Uint8Array(),
  info: joined(utf8(`${NAME} ${purpose}`), bound),
});

const cipherKey = (secret: CryptoKey, params: HkdfParams): Promise<CryptoKey> =>
  crypto.subtle.deriveKey(params, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

async function seal(key: CryptoKey, label: string, bytes: Bytes): Promise<Bytes> {
  const iv = randomBytes(IV_BYTES);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(`${NAME} ${label}`) }, key, bytes);
  return joined(Uint8Array.of(FORMAT), iv, new Uint8Array(sealed));
}

async function open(key: CryptoKey, label: string, box: Bytes): Promise<Bytes> {
  if (box[0] > FORMAT) throw new NewerFormat('this talk was written with a newer version of tycho.talk');
  if (box[0] !== FORMAT) throw new Error('this was not written by tycho.talk');
  const iv = box.subarray(1, 1 + IV_BYTES);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(`${NAME} ${label}`) }, key, box.subarray(1 + IV_BYTES)));
}

export class TalkKey {
  readonly id: string;
  readonly raw: Bytes;
  private readonly contents: CryptoKey;
  private readonly names: CryptoKey;

  private constructor(id: string, raw: Bytes, contents: CryptoKey, names: CryptoKey) {
    this.id = id;
    this.raw = raw;
    this.contents = contents;
    this.names = names;
  }

  static make(id = toBase64Url(randomBytes(ID_BYTES))): Promise<TalkKey> {
    return TalkKey.from(id, randomBytes(KEY_BYTES));
  }

  static async from(id: string, raw: Bytes): Promise<TalkKey> {
    const secret = await hkdf(raw);
    const names = await crypto.subtle.deriveKey(derived('names'), secret, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
    return new TalkKey(id, raw, await cipherKey(secret, derived('contents')), names);
  }

  seal(label: string, bytes: Bytes): Promise<Bytes> {
    return seal(this.contents, `${this.id} ${label}`, bytes);
  }

  open(label: string, box: Bytes): Promise<Bytes> {
    return open(this.contents, `${this.id} ${label}`, box);
  }

  partId(name: string): Promise<string> {
    return this.idOf(utf8(name));
  }

  async fileId(part: string, bytes: Bytes): Promise<string> {
    return this.fileIdOf(part, await sumOf(bytes));
  }

  fileIdOf(part: string, sum: Uint8Array): Promise<string> {
    return this.idOf(joined(utf8(`file ${part} `), sum));
  }

  private async idOf(name: Bytes): Promise<string> {
    return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', this.names, name), 0, ID_BYTES));
  }

  async wrapFor(publicKey: string): Promise<Bytes> {
    const to = fromBase64Url(publicKey);
    const once = (await crypto.subtle.generateKey(CURVE, false, ['deriveBits'])) as CryptoKeyPair;
    const from = new Uint8Array(await crypto.subtle.exportKey('raw', once.publicKey));
    const key = await sharedKey(once.privateKey, await crypto.subtle.importKey('raw', to, CURVE, true, []), from, to);
    return joined(from, await seal(key, `${this.id} key`, this.raw));
  }
}

async function sharedKey(own: CryptoKey, other: CryptoKey, from: Uint8Array, to: Uint8Array): Promise<CryptoKey> {
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, own, 256);
  return cipherKey(await hkdf(secret), derived('key', joined(from, to)));
}

export class PersonKey {
  readonly publicKey: string;
  readonly text: string;
  private readonly secret: CryptoKey;

  private constructor(publicKey: string, text: string, secret: CryptoKey) {
    this.publicKey = publicKey;
    this.text = text;
    this.secret = secret;
  }

  static async make(): Promise<PersonKey> {
    const pair = (await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])) as CryptoKeyPair;
    const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
    return PersonKey.from(JSON.stringify({ kty, crv, x, y, d }));
  }

  static async from(text: string): Promise<PersonKey> {
    const jwk = JSON.parse(text) as JsonWebKey;
    const secret = await crypto.subtle.importKey('jwk', jwk, CURVE, false, ['deriveBits']);
    return new PersonKey(toBase64Url(joined(Uint8Array.of(4), fromBase64Url(jwk.x!), fromBase64Url(jwk.y!))), text, secret);
  }

  async unwrap(id: string, wrapped: Bytes): Promise<TalkKey> {
    const from = wrapped.slice(0, POINT_BYTES);
    const key = await sharedKey(this.secret, await crypto.subtle.importKey('raw', from, CURVE, true, []), from, fromBase64Url(this.publicKey));
    return TalkKey.from(id, await open(key, `${id} key`, wrapped.slice(POINT_BYTES)));
  }
}
