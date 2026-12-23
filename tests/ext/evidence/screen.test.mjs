// The questions the evidence driver answers in an agent's terminal (tests/ext/evidence/driver/
// screen.cjs), on the screens Claude Code 2.1.354 and codex-cli 0.177.4 showed on 2026-12-21: each gets
// the person's answer, and a screen that is no question gets no key.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { questionOn, plainScreen } = createRequire(import.meta.url)("./driver/screen.cjs");

const ESC = "\u001b";
const TRUST_CLAUDE = `${ESC}[1m Trust this folder?${ESC}[22m\r\n /tmp/x/ws\r\n Files here can run code without asking. Learn more\r\n ${ESC}[38;5;153m❯${ESC}[39m  No, exit\r\n    Yes, I trust this folder\r\n enter to confirm ·  esc to cancel\r\n`;
const TRUST_CODEX = `${ESC}]10;?${ESC}\\${ESC}[3;3HFolder access${ESC}[6;1HTrust${ESC}[6;7Hthis${ESC}[6;12Hfolder?${ESC}[9;1H› 1. Trust and continue${ESC}[10;3H2.${ESC}[10;6HBack${ESC}[10;11Hto${ESC}[10;14HAgent${ESC}[10;20HCommand${ESC}[10;28HCenter${ESC}[12;1Henter continue · esc back · ^c quit`;
const HOOKS_CODEX = `${ESC}[2;1HHooks${ESC}[2;8Heed review${ESC}[3;1H1 hook is new or changed.${ESC}[6;1H› 1. Review hooks${ESC}[7;3H2.${ESC}[7;6HTrust${ESC}[7;12Hall${ESC}[7;16Hand${ESC}[7;20Hcontinue${ESC}[8;3H3.${ESC}[8;6HContinue${ESC}[8;15Hwithout${ESC}[8;23Htrusting${ESC}[8;32H(hooks${ESC}[8;39Hwon't${ESC}[8;45Hrun)${ESC}[10;1Henter confirm · esc skip`;
const UPDATE_CODEX = `${ESC}[2;1HUpdate available · 0.177.4 → 0.178.0${ESC}[5;1H› 1. Update now (runs \`npm install -g @openai/codex\`)${ESC}[6;3H2.${ESC}[6;6HSkip${ESC}[7;3H3.${ESC}[7;6HSkip${ESC}[7;11Huntil${ESC}[7;17Hnext${ESC}[7;22Hversion${ESC}[9;1Henter continue · esc skip`;

test("claude's trust question marks No: the mark moves down, and Enter comes only on Yes", () => {
  const first = questionOn(TRUST_CLAUDE);
  assert.deepEqual(first, {
    name: "claude: trust this folder",
    send: "\u001b[B",
    enter: false,
    answers: false,
  });
  // After Down only the two changed lines are drawn.
  const moved = questionOn("    No, exit\r\n ❯  Yes, I trust this folder\r\n");
  assert.deepEqual([moved.send, moved.enter, moved.answers], ["", true, true]);
});

test("codex: the folder is trusted, the hooks are left for /hooks", () => {
  const trust = questionOn(TRUST_CODEX);
  assert.deepEqual([trust.name, trust.send, trust.enter], ["codex: trust this folder", "", true]);
  const hooks = questionOn(HOOKS_CODEX);
  assert.deepEqual([hooks.send, hooks.enter, hooks.answers], ["3", false, true]);
});

test("codex's update screen, whose marked answer installs the update, is skipped", () => {
  const update = questionOn(UPDATE_CODEX);
  assert.deepEqual([update.send, update.enter], ["2", false]);
});

test("a permission question gets Enter only while Yes is marked", () => {
  const asked = (mark) =>
    questionOn(
      ` Do you want to proceed?\r\n ${mark === 1 ? "❯" : " "} 1. Yes\r\n ${mark === 2 ? "❯" : " "} 2. No\r\n`,
    );
  assert.deepEqual([asked(1).send, asked(1).enter], ["", true]);
  assert.equal(asked(2).send, undefined);
});

test("a screen that is no question gets no key", () => {
  for (const screen of [
    "",
    "› Ask Codex to do anything\r\n  ? for shortcuts",
    '❯ Try "edit <filepath> to…"\r\n ⏵⏵ accept edits on',
    " Something new?\r\n❯ 1. Yes, and install it\r\n  2. No",
    "I would trust this folder and continue.",
  ])
    assert.equal(questionOn(screen), null, screen);
  assert.equal(plainScreen(`${ESC}]0;title\u0007A ${ESC}[31mB${ESC}[0m\r\n`), "ab");
});
