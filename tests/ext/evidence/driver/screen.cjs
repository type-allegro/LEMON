"use strict";
// Reading the screen of an agent that runs in a terminal, and the questions it asks there. No vscode
// here: tests/ext/evidence/screen.test.mjs checks it with the screens of the real programs.

/**
 * What an interactive agent asks in its own screen before or while it works, and how the person
 * answers. `match` is tested on the screen's text without escape sequences and spaces, in small
 * letters. `keys` answers at once; without it the answer is Enter, sent only while `marked` is the
 * marked line, which `next` moves the mark to. The texts are those of Claude Code 2.1.354 (whose
 * trust question marks "No, exit") and codex-cli 0.177.4. A screen that is not in this list gets no
 * key: a blind Enter once started an update of the person's codex.
 */
const TERMINAL_QUESTIONS = [
  {
    name: "claude: trust this folder",
    match: /yes,itrustthisfolder/,
    marked: /❯(\d\.)?yes,itrustthisfolder[^❯]*$/,
    next: "\u001b[B",
  },
  {
    name: "claude: may it do this",
    match: /doyouwantto[^❯]*❯/,
    marked: /❯(\d\.)?yes[^❯]*$/,
  },
  // The marked answer here installs the new version: the person skips it. codexCommand turns the
  // check off, but not for the codex that starts the daemon. The third answer would be remembered.
  {
    name: "codex: a new version, skipped",
    match: /updatenow\(runs.*2\.skip3\.skipuntilnextversion/,
    keys: "2",
  },
  // Connect wrote LEMON's hooks: the person looks at them later, with /hooks (section 19.4).
  { name: "codex: new hooks, not trusted yet", match: /continuewithouttrusting/, keys: "3" },
  {
    name: "codex: trust this folder",
    match: /trustandcontinue/,
    marked: /›(\d\.)?trustandcontinue[^›]*$/,
  },
];

/** The text of a terminal's output: no escape sequences and no spaces, in small letters. */
function plainScreen(raw) {
  return (
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b(\[[0-?]*[ -/]*[@-~]|[()][A-Z0-9]|[=>78A-Z])/g, "")
      .replace(/\s+/g, "")
      .toLowerCase()
  );
}

/**
 * The question on the screen, or null: { name, send, enter, answers }. `send` is what to type now
 * (`enter`: with Enter after it), undefined while the marked answer is not the one to give and no
 * key is known that moves the mark; `answers` is false for a key that only moves the mark.
 */
function questionOn(raw) {
  const screen = plainScreen(raw);
  const question = TERMINAL_QUESTIONS.find((q) => q.match.test(screen));
  if (!question) return null;
  const { name, keys, marked, next } = question;
  if (keys) return { name, send: keys, enter: false, answers: true };
  if (marked.test(screen)) return { name, send: "", enter: true, answers: true };
  return { name, send: next, enter: false, answers: false };
}

module.exports = { plainScreen, questionOn };
