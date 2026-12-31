import assert from "node:assert/strict";
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../scripts/chrome.mjs";
import { caretAtEnd, front } from "./helpers/apply.mjs";
import {
  C,
  clean,
  converge,
  ONLINE,
  open,
  sessionUrl,
  show,
  STATE,
  talk,
  TALK,
  TEXT,
} from "./helpers/client.mjs";
import { type } from "./helpers/editor.mjs";
import { until } from "./helpers/session.mjs";

const el = (slide, selector) =>
  `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector(${JSON.stringify(selector)})`;
const REFUSED = [
  /ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/,
  /status of 404 .*\/\.session\/(events|presence)/,
];
const TOASTS = `[...document.querySelectorAll('.beeson-session-toast')].map((t) => t.textContent)`;
const ASIDE = "Your text is kept under Set aside in Version History.";
const first = (words) => (text) =>
  text.replace("<p>First slide</p>", `<p>First slide${words}</p>`);
const second = (words) => (text) =>
  text.replace("<p>Second slide</p>", `<p>Second slide${words}</p>`);

async function opened(t, names) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const pages = [];
  for (const name of names)
    pages.push(await open(browser, sessionUrl(server.edit), { name }));
  await converge(server, pages);
  return { browser, server, pages };
}

async function write(page, slide, words) {
  await front(page);
  await show(page, ["One", "Two"][slide]);
  await caretAtEnd(page, el(slide, "p"));
  await type(page, words);
}

async function kill(server) {
  await until(
    () => !existsSync(join(server.talk, ".session", "journal.jsonl")),
    "the journal to be empty",
  );
  server.edit.child.kill("SIGKILL");
  await server.edit.exited;
}

const startAgain = (server) =>
  server.start(["--port", String(server.edit.port)]);

async function restart(server, pages) {
  await startAgain(server);
  await reconnect(pages);
}

async function reconnect(pages) {
  for (const page of pages) await page.evaluate(`${C}.tryNow(); true`);
  for (const page of pages) await page.waitFor(ONLINE, 40_000);
}

test(
  "an older index.html that is put back while the server is ended keeps the newer edits of three open pages, once each",
  { timeout: 180_000 },
  async (t) => {
    const { server, pages } = await opened(t, ["Ann", "Ben", "Cy"]);
    await write(pages[0], 0, " one");
    const older = await converge(server, pages);
    assert.equal(older, first(" one")(TALK));
    await write(pages[0], 0, " two");
    await converge(server, pages);
    await write(pages[1], 1, " three");
    const newer = await converge(server, pages);
    await kill(server);
    writeFileSync(server.file, older);
    await write(pages[2], 1, " four");
    await restart(server, pages);
    await until(
      () => server.read() !== older,
      "the newer edits to be written into index.html again",
    );
    const text = await converge(server, pages);
    assert.equal(text, second(" three four")(first(" one two")(TALK)));
    assert.equal(newer, second(" three")(first(" one two")(TALK)));
    for (const page of pages) {
      assert.equal(await page.evaluate(STATE), "Saved to index.html");
      clean(page, REFUSED);
    }
  },
);

test(
  "an older folder of a talk, put back with the files of its session, keeps the newer edits of a page that was opened later",
  { timeout: 180_000 },
  async (t) => {
    const { browser, server, pages } = await opened(t, ["Ann"]);
    await write(pages[0], 0, " one");
    await converge(server, pages);
    await kill(server);
    const backup = join(server.root, "backup");
    cpSync(join(server.talk, ".session"), backup, { recursive: true });
    const older = server.read();
    await restart(server, pages);
    await pages[0].close();
    const page = await open(browser, sessionUrl(server.edit), { name: "Ben" });
    await write(page, 1, " two");
    await converge(server, [page]);
    await kill(server);
    rmSync(join(server.talk, ".session"), { recursive: true });
    cpSync(backup, join(server.talk, ".session"), { recursive: true });
    writeFileSync(server.file, older);
    await restart(server, [page]);
    await until(
      () => server.read() !== older,
      "the newer edit to be written into index.html again",
    );
    assert.equal(
      await converge(server, [page]),
      second(" two")(first(" one")(TALK)),
    );
    clean(page, [...REFUSED, /status of 400 .*\/\.session\/hello/]);
  },
);

test(
  "a page whose text has no version in common with the server sets it aside with a message when words of it are replaced",
  { timeout: 180_000 },
  async (t) => {
    const { server, pages } = await opened(t, ["Ann"]);
    await write(pages[0], 0, " one");
    await converge(server, pages);
    await kill(server);
    rmSync(join(server.talk, ".session", "lineage.jsonl"), { force: true });
    writeFileSync(server.file, TALK);
    await restart(server, pages);
    await pages[0].waitFor(
      `${TOASTS}.some((text) => text.includes(${JSON.stringify(ASIDE)}))`,
    );
    assert.equal(await converge(server, pages), TALK);
    clean(pages[0], REFUSED);
  },
);

test(
  "a text that another person deleted while a page was offline stays deleted, also over a restart of the server",
  { timeout: 180_000 },
  async (t) => {
    const { server, pages } = await opened(t, ["Ann", "Ben"]);
    const [ann, ben] = pages;
    await write(ann, 0, " one");
    const older = await converge(server, pages);
    for (const over of [false, true]) {
      await ann.evaluate(`(() => {
      window.__fetch ??= window.fetch;
      window.fetch = (input, init) => (String(input?.url ?? input).includes('/.session/') ? Promise.reject(new TypeError('offline')) : window.__fetch(input, init));
      return true;
    })()`);
      await write(ben, 1, over ? " later" : " now");
      await until(
        () => server.read().includes(over ? " now later" : " now"),
        "the edit of Ben to be written",
      );
      await ben.evaluate(`(() => {
      const list = ${el(1, "ul")};
      const item = list?.querySelector('li:nth-child(${over ? 1 : 2})');
      const range = document.createRange();
      list.closest('[contenteditable]')?.focus();
      range.selectNodeContents(item);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return document.execCommand('delete');
    })()`);
      const word = over ? "Alpha" : "Beta";
      await until(
        () => !server.read().includes(word),
        `${word} to be deleted from index.html`,
      );
      if (over) {
        await kill(server);
        await startAgain(server);
      }
      await ann.evaluate("window.fetch = window.__fetch; true");
      await reconnect(pages);
      const text = await converge(server, pages);
      assert.ok(!text.includes(word), `${word} came back`);
      assert.ok(
        text.includes("First slide one") &&
          text.includes(over ? " now later" : " now"),
      );
    }
    assert.notEqual(server.read(), older);
    assert.equal(await ann.evaluate(`${TEXT}`), server.read());
  },
);
