// What a screen reader is given in one language: the tree of every whole window, written below
// out/access/ for a person to read, and each rule of `rules.ts` over all of them (docs/desktop.md
// sections 11.2, 15.3 and 15.4). Each language has a test file of its own. The English windows are gone
// through with Tab as well, so that none is opened a second time for it.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import type { Language } from "../sample.ts";
import { aroundWithTab } from "./round.ts";
import { LISTED, RULES } from "./rules.ts";
import { WINDOWS, treeOf } from "./windows.ts";

/** What breaks a rule, with the windows it was met in. */
type Broken = Map<string, string[]>;

export function testTrees(language: Language): void {
  const rules = Object.entries(language === "en" ? { ...LISTED, ...RULES } : RULES);
  const broken = new Map<string, Broken>();
  const problems: string[] = [];
  /** What is wrong on the way around each window. The keys are the same in both languages. */
  const rounds = new Map<string, string[]>();
  before(async () => {
    const harness = await openHarness();
    const left = [...WINDOWS];
    const read = async () => {
      for (let shot = left.shift(); shot; shot = left.shift()) {
        const { top, view } = await treeOf(harness, shot, language);
        for (const [name, rule] of rules) {
          const met = broken.get(name) ?? new Map<string, string[]>();
          broken.set(name, met);
          for (const what of rule(top, language)) {
            const windows = met.get(what) ?? [];
            if (!windows.includes(shot.name)) met.set(what, [...windows, shot.name]);
          }
        }
        // After its tree was read: nobody has touched the window until then.
        if (language === "en") rounds.set(shot.name, await aroundWithTab(view.page));
        problems.push(...view.problems);
        await view.close();
      }
    };
    try {
      await Promise.all([read(), read(), read(), read()]);
    } finally {
      await harness.close();
    }
  });

  describe(`the tree of every window, ${language}`, () => {
    test("nothing goes wrong while they are read", () => assert.deepEqual(problems, []));
    for (const [name] of rules)
      test(name, () => {
        const met = [...(broken.get(name) ?? [])].map(
          ([what, [first, ...others]]) =>
            `${what} (${first}${others.length > 0 ? ` and ${others.length} more` : ""})`,
        );
        assert.deepEqual(met, []);
      });
  });

  if (language === "en")
    describe("Tab goes through every window and comes back", () => {
      for (const { name } of WINDOWS) test(name, () => assert.deepEqual(rounds.get(name), []));
    });
}
