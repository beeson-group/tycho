import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProject, Replica } from "../../theme/edit.mjs";

const PARAGRAPHS = 6;
const DECK = `<!doctype html>\n<html>\n<head></head>\n<body>\n${Array.from({ length: PARAGRAPHS }, (_, i) => `<section>\n  <h2>Slide ${i}</h2>\n  <p>Words of slide ${i}.</p>\n</section>\n`).join("")}</body>\n</html>\n`;

export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p) => next() < p, int: (n) => Math.floor(next() * n) };
}

export class Server {
  constructor(deck = DECK) {
    this.root = mkdtempSync(join(tmpdir(), "slides devices-"));
    this.file = join(this.root, "index.html");
    this.session = join(this.root, ".session");
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.file, deck);
    this.open();
  }

  open() {
    this.project = openProject({ root: this.root, log: () => {} });
  }

  async post(route, value) {
    const body = Buffer.from(JSON.stringify(value));
    const answer = await this.project.handle(
      {
        method: "POST",
        path: `.session/${route}`,
        query: "",
        headers: { "content-type": "application/json" },
        body,
        direct: true,
      },
      `.session/${route}`,
    );
    if (answer.status !== 200)
      throw new Error(`${route}: ${answer.status} ${answer.body}`);
    return JSON.parse(String(answer.body));
  }

  async events(token, since) {
    const answer = await this.project.handle(
      {
        method: "GET",
        path: ".session/events",
        query: `token=${token}&since=${since}&hold=0`,
        headers: {},
        body: Buffer.alloc(0),
        direct: true,
      },
      ".session/events",
    );
    return answer.status === 200 ? JSON.parse(String(answer.body)) : null;
  }

  async copy() {
    await this.project.disk.flush();
    return readFileSync(this.file, "utf8");
  }

  close() {
    return this.project.close({ toldWaitMs: 0 });
  }

  async remove() {
    await this.close();
    rmSync(this.root, { recursive: true, force: true });
  }
}

export class Device {
  constructor(name) {
    this.name = name;
    this.replica = null;
    this.online = false;
    this.fork = null;
    this.apart = false;
  }

  async hello(server) {
    const { replica, fork } = this;
    const request = {
      name: this.name,
      person: this.person,
      token: this.token,
      was: replica?.sender,
      past: replica?.lineage,
      ...(fork
        ? { newer: replica.newerThan(fork.v, fork.text, fork.applied) }
        : {}),
    };
    const answer = await server.post("hello", request);
    Object.assign(this, { person: answer.person, token: answer.token });
    if (answer.fork !== undefined) {
      this.fork = {
        v: answer.fork,
        text: answer.text,
        applied: answer.applied,
      };
      return;
    }
    this.fork = null;
    if (replica) {
      replica.rebind(answer.client);
      replica.resync(answer.text, answer.v, answer.applied);
      this.apart ||= !!answer.apart;
    } else this.replica = new Replica(answer.client, answer.text, answer.v);
    this.replica.past = answer.past;
    this.online = true;
  }

  async send(server, lose = false) {
    const request = this.replica.outgoing();
    if (!request) return;
    const answer = await server.post("op", { ...request, token: this.token });
    if (!lose) this.replica.answer(request, answer);
  }

  async receive(server) {
    const answer = await server.events(this.token, this.replica.version);
    if (answer?.ops) this.replica.receiveAll(answer.ops);
    if (!answer?.ops || this.replica.needsResync) this.online = false;
  }

  async step(server) {
    if (!this.online) return this.hello(server);
    await this.receive(server);
    if (this.online) await this.send(server);
  }

  write(r, word, slide = r.int(PARAGRAPHS)) {
    const text = this.replica.mine;
    const at = text.indexOf(".</p>", text.indexOf(`<h2>Slide ${slide}</h2>`));
    const spaces = [at];
    for (
      let i = text.lastIndexOf(" ", at);
      i > text.lastIndexOf("<p>", at);
      i = text.lastIndexOf(" ", i - 1)
    )
      spaces.push(i);
    const place = r.chance(0.6) ? at : spaces[r.int(spaces.length)];
    this.replica.edit(`${text.slice(0, place)} ${word}${text.slice(place)}`);
  }
}

export async function olderText(seed, edits) {
  const r = random(seed);
  const server = new Server();
  const devices = ["Ann", "Ben", "Cy"].map((name) => new Device(name));
  const words = [];
  const write = (device) => {
    words.push(
      Array.from({ length: 8 }, () => String.fromCharCode(97 + r.int(26))).join(
        "",
      ),
    );
    device.write(
      r,
      words.at(-1),
      edits.apart ? 2 * devices.indexOf(device) + r.int(2) : undefined,
    );
  };
  try {
    for (const device of devices) await device.hello(server);
    let older = null;
    const from = r.int(edits.newer);
    for (let i = 0; i < edits.newer; i++) {
      if (i === from) older = await server.copy();
      const device = devices[r.int(3)];
      write(device);
      if (r.chance(0.8)) await devices[r.int(3)].step(server);
    }
    for (const device of devices)
      if (device.online && r.chance(0.3))
        await device.send(server, r.chance(0.7));
    await server.copy();
    await server.close();
    if (edits.putBack !== false) writeFileSync(server.file, older);
    server.open();
    for (const device of devices) device.online = false;
    for (let i = 0; i < edits.after; i++) {
      write(devices[r.int(3)]);
      for (let k = r.int(3); k >= 0; k--) await devices[r.int(3)].step(server);
    }
    for (let round = 0; round < 20; round++)
      for (const device of devices) await device.step(server);
    const text = server.project.authority.text;
    const same =
      devices.every((d) => d.replica.mine === text) &&
      (await server.copy()) === text;
    const times = words.map((word) => text.split(word).length - 1);
    return {
      words: words.length,
      lost: times.filter((n) => n === 0).length,
      doubled: times.filter((n) => n > 1).length,
      same,
      apart: devices.some((d) => d.apart),
    };
  } finally {
    await server.remove();
  }
}
