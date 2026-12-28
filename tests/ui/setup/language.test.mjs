// A change of the language reaches every text on the screen (docs/desktop.md 15.1): a part that keeps
// its last drawing has to follow it too. Every whole window of Lite, the requests, the setup, the
// settings and the notices is opened in English and changed to Korean.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { app } from "../../../ui/l10n/app.ts";
import { asks } from "../../../ui/l10n/asks.ts";
import { lite } from "../../../ui/l10n/lite.ts";
import { parts } from "../../../ui/l10n/parts.ts";
import { setup } from "../../../ui/l10n/setup.ts";
import { openHarness, sizeOf } from "../harness.ts";
import { TABLE } from "../table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const every = (text) => (typeof text === "string" ? [text] : Object.values(text));
/** What says something in English and something else in Korean, with a place for each value. */
const ENGLISH = Object.values({ ...app, ...asks, ...lite, ...parts, ...setup }).flatMap(
  ([en, ko]) =>
    every(en)
      .filter((text) => !every(ko).includes(text))
      // A text that is almost only a value would find the words of the project.
      .filter((text) => text.replace(/\{[^}]*\}/g, "").replace(/[^A-Za-z]/g, "").length > 3)
      .map((text) =>
        text
          .split(/\{[^}]*\}/)
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".+"),
      ),
);

/** Every text and every name in the parts that are drawn here. The panels of Pro have a test of their own. */
const words = (page) =>
  page.evaluate(() => {
    const NAMES = ["aria-label", "placeholder", "title", "data-tip"];
    const PARTS =
      ".ui-title, .app-main > .ui-notice, .lite, .setup, .versions, [role=dialog], [role=menu]";
    const found = new Set();
    for (const part of document.querySelectorAll(PARTS)) {
      const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) found.add(node.data.trim());
      for (const one of [part, ...part.querySelectorAll("*")])
        for (const name of NAMES) found.add(one.getAttribute(name));
    }
    return [...found].filter(Boolean);
  });

/** What the project and its agents wrote. A text with a code is the host's: the window has it in both. */
const written = (page) =>
  page.evaluate(() => {
    const found = [];
    const isTold = ({ code }) => typeof code === "string" && !code.startsWith("sample.");
    const look = (value) => {
      if (typeof value === "string") found.push(value);
      else if (value && typeof value === "object" && !isTold(value))
        for (const one of Object.values(value)) look(one);
    };
    look(window.harness.sample);
    return found;
  });

const OWN = /^(lite|setup)-|^pro-(settings|versions)/;
const WINDOWS = TABLE.filter(
  ({ name, piece, of, part }) =>
    OWN.test(name) && !piece && !of && !part && !/-at-|-\d+$/.test(name),
);

describe("from English to Korean", { concurrency: 4 }, () => {
  for (const { name, draft, size = sizeOf(draft), open, before } of WINDOWS)
    test(name, async () => {
      const view = await harness.open({ address: draft, size, language: "en", ...open });
      try {
        await before?.(view);
        const old = new RegExp(`^(?:${ENGLISH.join("|")})$`);
        const own = (await words(view.page)).filter((text) => old.test(text));
        const project = new Set(await written(view.page));
        assert.ok(own.length > 0);
        await view.send({ type: "look", language: "ko", dark: false });
        await view.page.locator('html[lang="ko"]').waitFor();
        await view.page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        const left = (await words(view.page)).filter(
          (text) => old.test(text) && !project.has(text),
        );
        assert.deepEqual(left, []);
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });
});
