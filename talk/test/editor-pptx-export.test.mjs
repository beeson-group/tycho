import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { launch } from "../scripts/chrome.mjs";
import { editorPage } from "./helpers/editor.mjs";
import { E } from "./helpers/apply.mjs";
import { CLIENT } from "./helpers/session-mode.mjs";

const FETCH = (status) => `(() => {
  window.__calls = [];
  window.__downloads = [];
  window.__finish = null;
  const later = new Promise((done) => (window.__finish = done));
  window.fetch = async (url, init = {}) => {
    window.__calls.push({ url: String(url), method: init.method ?? 'GET' });
    if (${status} !== 202) return new Response(JSON.stringify({ error: 'refused' }), { status: ${status} });
    if (init.method === 'POST') return new Response('{"running":true}', { status: 202 });
    await later;
    return new Response('pptx', { status: 200 });
  };
  HTMLAnchorElement.prototype.click = function () { window.__downloads.push(this.download); };
  return true;
})()`;
const dialog = "dialog.beeson-edit-dialog.pptx";
const boxes = `[...document.querySelectorAll('${dialog} h3, ${dialog} > p, ${dialog} .command, ${dialog} .status, ${dialog} .row button')].map((el) => JSON.stringify(el.getBoundingClientRect()))`;
const statusText = `document.querySelector('${dialog} .status').textContent`;
const open = async (page) => {
  void page
    .evaluate(`${E}.exec('file.export.pptx').then(() => true)`)
    .catch(() => {});
  await page.waitFor(`!!document.querySelector('${dialog}[open]')`);
};

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

test("the PowerPoint dialog of a session exports the deck in the mode picked, and nothing else moves", async () => {
  const page = await editorPage(browser, {
    client: CLIENT,
    query: "edit&still&session",
  });
  try {
    await page.evaluate(FETCH(202));
    await open(page);
    const buttons = await page.evaluate(
      `[...document.querySelectorAll('${dialog} .row button')].map((b) => b.value)`,
    );
    assert.deepEqual(buttons, ["export", "copy", "close"]);
    await page.evaluate(
      `[...document.querySelectorAll('${dialog} .beeson-export-mode button')].find((b) => b.textContent.includes('Light')).click(), true`,
    );
    const mode = await page.evaluate(
      `document.querySelector('${dialog} code').textContent.match(/--mode (\\w+)/)[1]`,
    );
    assert.equal(mode, "light");
    await page.evaluate(`new Promise((done) => setTimeout(() => done(true), 500))`);
    const before = await page.evaluate(boxes);
    await page.evaluate(
      `document.querySelector('${dialog} button[value="export"]').click(), true`,
    );
    await page.waitFor(`window.__calls.length >= 1`);
    assert.match(await page.evaluate(statusText), /^Writing slides\.pptx/);
    assert.deepEqual(await page.evaluate(boxes), before);
    assert.equal(
      await page.evaluate(
        `document.querySelector('${dialog} button[value="export"]').disabled`,
      ),
      true,
    );
    const first = await page.evaluate("window.__calls[0]");
    assert.equal(first.method, "POST");
    assert.match(first.url, new RegExp(`\\.session/pptx\\?mode=${mode}$`));
    await page.evaluate("window.__finish(), true");
    await page.waitFor(`window.__downloads.length === 1`);
    assert.deepEqual(await page.evaluate("window.__downloads"), [
      "slides.pptx",
    ]);
    await page.waitFor(`/downloaded$/.test(${statusText})`);
    assert.deepEqual(await page.evaluate(boxes), before);
  } finally {
    await page.close();
  }
});

test("a guest is told to run the command, and a deck without a session only shows the command", async () => {
  const guest = await editorPage(browser, {
    client: CLIENT,
    query: "edit&still&session",
  });
  try {
    await guest.evaluate(FETCH(403));
    await open(guest);
    await guest.evaluate(
      `document.querySelector('${dialog} button[value="export"]').click(), true`,
    );
    await guest.waitFor(`/^Only the host/.test(${statusText})`);
    assert.equal(
      await guest.evaluate(
        `document.querySelector('${dialog} button[value="export"]').disabled`,
      ),
      false,
    );
  } finally {
    await guest.close();
  }
  const alone = await editorPage(browser);
  try {
    await open(alone);
    assert.deepEqual(
      await alone.evaluate(
        `[...document.querySelectorAll('${dialog} .row button')].map((b) => b.value)`,
      ),
      ["copy", "close"],
    );
  } finally {
    await alone.close();
  }
});
