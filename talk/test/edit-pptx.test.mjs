import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startRelay } from "../scripts/relay.mjs";
import { start } from "../src/edit/command.ts";
import { guestKey, post, raw, talkFolder, until } from "./helpers/session.mjs";

test(
  "the host exports the saved deck to PowerPoint in the mode of the request, and a guest cannot",
  { timeout: 60_000 },
  async (t) => {
    const { root, talk, config } = talkFolder(t);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    process.env.XDG_CONFIG_HOME = config;
    const calls = [];
    let finish;
    const edit = await start({
      folder: talk,
      port: 0,
      log: () => {},
      exportPptx: (folder, mode) => {
        calls.push({ folder, mode });
        return new Promise(
          (done) =>
            (finish = () => (
              writeFileSync(join(folder, "slides.pptx"), `pptx ${mode}`),
              done()
            )),
        );
      },
    });
    t.after(() => edit.close());
    const api = `/${edit.key}/.session/pptx`;

    assert.equal(
      (await raw(edit.port, "POST", `${api}?mode=sepia`)).status,
      400,
    );
    assert.equal(
      (await raw(edit.port, "POST", `${api}?mode=light`)).status,
      202,
    );
    assert.deepEqual(calls, [{ folder: edit.root, mode: "light" }]);
    const again = await raw(edit.port, "POST", `${api}?mode=dark`);
    assert.equal(again.status, 409);
    assert.match(again.json().error, /already/);
    assert.equal(calls.length, 1);
    assert.equal((await raw(edit.port, "GET", api)).status, 202);
    finish();
    await until(async () => (await raw(edit.port, "GET", api)).status === 200);
    const file = await raw(edit.port, "GET", api);
    assert.equal(file.text, "pptx light");
    assert.match(
      file.headers["content-disposition"],
      /attachment; filename="slides.pptx"/,
    );

    const secret = "a secret of the group, long enough";
    const relay = await startRelay({ host: "127.0.0.1", secret });
    t.after(() => relay.close());
    assert.equal(
      (
        await post(edit.port, `/${edit.key}/.session/share`, {
          relay: relay.url,
          secret,
        })
      ).status,
      200,
    );
    const link = `${relay.url}/${await guestKey(edit)}/.session/pptx`;
    const guest = await fetch(`${link}?mode=dark`, {
      method: "POST",
    });
    assert.equal(guest.status, 403);
    assert.equal((await fetch(link)).status, 403);
    assert.equal(calls.length, 1);
  },
);
