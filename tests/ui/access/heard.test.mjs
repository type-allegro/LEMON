// What was met when every tree was read once beside its picture (docs/desktop.md sections 11.2, 12.3,
// 12.10, 15.3 and 15.4) and what no rule of rules.ts can know: a word that says something else than the
// screen, a difference that is only a colour, and the sentence of a block.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { all, above, readTree } from "./tree.ts";
import { openShot, WINDOWS } from "./windows.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

async function read(name, run, more = {}) {
  const shot = WINDOWS.find((one) => one.name === name);
  assert.ok(shot, `tests/ui/table.ts has no window ${name}`);
  const view = await openShot(harness, shot, more);
  try {
    const top = await readTree(view.page);
    await run(all(top), view.page);
  } finally {
    await view.close();
  }
}
const named = (entries, role, name) =>
  entries.filter(
    (one) =>
      one.role === role && (name instanceof RegExp ? name.test(one.name) : one.name === name),
  );

describe(
  "a block says its name, how it stands, how far it is and who works on it",
  { concurrency: 4 },
  () => {
    // The sentence of 11.2 and 15.4: `Warn over limit, in progress, 60 percent, Claude Code`.
    for (const [language, wanted] of [
      [
        "en",
        [
          /^Shorten the examples, in progress, 65 ?(%|percent), .*Cursor/,
          /^Work out what is left, done$/,
          /^Command to set a limit, to do$/,
        ],
      ],
      [
        "ko",
        [
          /^예제 줄이기, 진행 중, 65 ?(%|퍼센트), .*Cursor/,
          /^남은 금액 계산, 끝남$/,
          /^한도 정하는 명령, 시작 전$/,
        ],
      ],
    ])
      test(`the blocks of Lite, ${language}`, () =>
        read(
          "lite-ask",
          (entries) => {
            for (const name of wanted)
              assert.equal(
                named(entries, "button", name).length,
                1,
                `${name} in ${JSON.stringify(entries.filter(({ states }) => states.expanded === false).map((one) => one.name))}`,
              );
          },
          { language },
        ));

    test("a block that waits says so once", () =>
      read("lite-ask", (entries) => {
        const [block] = named(entries, "button", /^Months in local time/);
        assert.doesNotMatch(block.name, /waits for you.*Waiting/);
      }));

    test("a row of the small plan that waits says so once", () =>
      read(
        "lite-ask",
        (entries) => {
          const [row] = entries.filter(
            ({ role, children }) =>
              role === "listitem" && children.some(({ name }) => name === "Monthly limits"),
          );
          const says = row.children.map(({ name }) => name);
          assert.equal(says.filter((words) => /^wait/i.test(words)).length, 1, says.join(" ¦ "));
        },
        { size: { width: 480, height: 640 } },
      ));

    test("a note above a block is said once", () =>
      read("lite-ask", (entries) => {
        const said = entries.filter(({ role, name }) => role === "text" && /^Added/.test(name));
        assert.deepEqual(
          said.map(({ name }) => name),
          ["Added: month end was wrong"],
        );
      }));

    test("a dropped step says so once", () =>
      read("lite-at-878", (entries) => {
        const isApart = ({ role, name, parent }) =>
          role === "text" && /^dropped/i.test(name) && parent?.role !== "button";
        const words = entries.filter(isApart);
        assert.equal(words.length, 1, JSON.stringify(words.map(({ name }) => name)));
      }));

    test("a step whose conversation ended is not in progress", () =>
      read(
        "lite-ended",
        (entries) => {
          const rows = entries.filter(
            ({ role, children }) =>
              role === "listitem" && children.some(({ name }) => name === "Stopped"),
          );
          assert.ok(rows.length > 0);
          for (const { children } of rows)
            assert.ok(!children.some(({ name }) => name === "in progress"), "in progress, Stopped");
        },
        { size: { width: 480, height: 640 } },
      ));
  },
);

describe("the map of the code says what is drawn on it", { concurrency: 4 }, () => {
  test("a folder has the number of files that stands on it", () =>
    read("pro-ask", async (entries, page) => {
      const drawn = await page
        .locator(".map-canvas header", { hasText: "test" })
        .first()
        .innerText();
      const count = drawn.match(/\d+/)?.[0];
      assert.ok(count, drawn);
      const [folder] = named(entries, "treeitem", /^test, /);
      assert.equal(folder.name, `test, ${count} files`);
    }));
});

describe("no difference is only a colour", { concurrency: 4 }, () => {
  test("the results in which two versions differ say so", () =>
    read("pro-two", async (entries, page) => {
      const marked = await page.locator(".start-differs").first().innerText();
      assert.ok(marked);
      const rows = entries.filter(
        ({ role, children }) => role === "row" && children.some(({ name }) => /^03\/04/.test(name)),
      );
      const words = rows.flatMap((row) =>
        all(row).flatMap(({ name, description }) => [name, description]),
      );
      assert.ok(
        words.some((word) => /differ/i.test(word)),
        JSON.stringify([...new Set(words)]),
      );
    }));
});

describe("a button says what it does without what stands beside it", { concurrency: 4 }, () => {
  for (const [name, role, called] of [
    ["lite-settings-about", "button", "Show"],
    ["lite-settings-data", "button", "Show"],
    ["pro-changes", "button", "Filter"],
    ["pro-changes", "button", "More"],
  ])
    test(`${called} in ${name}`, () =>
      read(name, (entries) =>
        assert.deepEqual(
          named(entries, role, called)
            .filter(({ description }) => description === "")
            .map((one) => `${one.name} in ${above(one).at(-1)?.name}`),
          [],
        ),
      ));

  test("the menu of a file in the tree has the name of the file", async () => {
    const view = await harness.open({ address: "pro:ask" });
    try {
      const { page } = view;
      const tree = page.getByRole("tree", { name: "Files", exact: true });
      await tree.waitFor();
      while (!(await tree.evaluate((one) => one === document.activeElement)))
        await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+F10");
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const name = all(await readTree(page)).find(({ role }) => role === "menu")?.name;
      assert.match(String(name), /budget\.mjs$/);
    } finally {
      await view.close();
    }
  });
});
