import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { announcementLink, parseAnnouncementFeed } from "../app/announcement.ts";

const script = fileURLToPath(new URL("../scripts/create-announcement.mjs", import.meta.url));
const run = (overrides = {}) => spawnSync(process.execPath, [script], {
  encoding: "utf8",
  env: {
    NOTICE_ID: "123", NOTICE_CATEGORY: "community", NOTICE_TITLE: "加入 PicLite 社群",
    NOTICE_FORMAT: "html", NOTICE_BODY: "<p>欢迎 <strong>加入</strong></p>",
    NOTICE_ACTION_LABEL: "加入群聊", NOTICE_ACTION_URL: "https://qm.qq.com/q/example", ...overrides,
  },
});

test("the publisher creates a feed the workbench can read, with either text or HTML", () => {
  for (const format of ["html", "text"]) {
    const body = format === "html" ? "<p>欢迎 <strong>加入</strong></p>" : "欢迎\n加入";
    const result = run({ NOTICE_FORMAT: format, NOTICE_BODY: body });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(parseAnnouncementFeed(JSON.parse(result.stdout)), {
      announcement: {
        id: "123", title: "加入 PicLite 社群", category: "community", body, format,
        action: { label: "加入群聊", url: "https://qm.qq.com/q/example" },
      },
    });
  }
});

test("the publisher can withdraw a notice, and rejects invalid or incomplete content", () => {
  const clear = run({ NOTICE_CATEGORY: "clear", NOTICE_TITLE: "", NOTICE_BODY: "" });
  assert.equal(clear.status, 0, clear.stderr);
  assert.deepEqual(parseAnnouncementFeed(JSON.parse(clear.stdout)), { announcement: null });
  for (const bad of [{ NOTICE_TITLE: "" }, { NOTICE_BODY: "a".repeat(4001) }, { NOTICE_ACTION_LABEL: "" }, { NOTICE_FORMAT: "script" }]) {
    const result = run(bad);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Invalid/);
  }
});

test("announcement links reject unsafe schemes, credentials and lookalike hosts", () => {
  for (const url of ["https://github.com/amiaoapp/PicLite/releases", "https://t.me/joinchat/example", "https://qm.qq.com/q/example"]) {
    assert.equal(announcementLink(url), url);
  }
  for (const url of ["javascript:alert(1)", "data:text/html,hello", "http://t.me/group", "https://user@t.me/group",
    "https://t.me.example.com/group", "https://github.com/amiaoapp/PicLite-fake", "https://t.me:8080/group", "//t.me/group"]) {
    assert.equal(announcementLink(url), null, url);
  }
});
