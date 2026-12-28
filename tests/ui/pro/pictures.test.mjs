// A picture is evidence only when it shows what its name says (docs/desktop.md section 17): the whole
// windows of Pro in tests/ui/table.ts are opened as tests/ui/shots.mjs opens them, and what makes
// each of these states is on the screen.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openShot } from "../compare.ts";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { chosen, TABLE, wholeNames } from "../table.ts";
import { LONG } from "./day.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the window of a picture and expects no error and no request to the outside. */
const shows = (name, run, language = "en") => {
  const [shot, ...others] = chosen([name]);
  assert.equal(others.length, 0, `${name} is one line`);
  assert.ok(wholeNames.includes(name), `${name} is a whole window`);
  return test(`${name} in ${language}`, async () => {
    const view = await openShot(harness, shot, language, "dark");
    try {
      await run(view.page, view);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });
};
const time = (page, said) => page.locator(".pro").getByText(said).first().waitFor();
const track = (page, name) => page.locator(".timeline-track").filter({ hasText: name });

/** What is shortened with dots, by the page or by the map, and nowhere says the whole. */
const unread = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((one) => one.checkVisibility() && !one.closest(".ui-unseen, [inert]"))
      .filter(
        (one) =>
          [...one.childNodes].some(({ nodeType, data }) => nodeType === 3 && /\S/.test(data)) &&
          (one.scrollWidth > one.clientWidth + 1
            ? getComputedStyle(one).textOverflow === "ellipsis"
            : /\S…\S/.test(one.textContent)),
      )
      .filter((one) => !one.closest("[data-tip], [data-tip-cut]"))
      .map((one) => one.textContent),
  );

test("every line of the table has a name of its own", () => {
  const names = TABLE.map(({ name }) => name);
  assert.deepEqual(
    names.filter((name, i) => names.indexOf(name) !== i),
    [],
  );
});

describe("names of 80 characters", { concurrency: 4 }, () => {
  for (const language of ["en", "ko"])
    shows(
      "pro-long",
      async (page) => {
        for (const [part, name] of [
          [".tree", LONG.folder],
          [".tree", LONG.file],
          [".timeline", LONG.step[language === "ko" ? 1 : 0]],
        ])
          await page.locator(part).first().getByText(name, { exact: true }).first().waitFor();
        await page.locator(".pro-panel-side").getByText(LONG.command).first().waitFor();
        // Section 15.3: a name that is cut can be read somewhere.
        assert.deepEqual(await unread(page), []);
        assert.deepEqual(await measure(page), []);
        const cards = page.locator(".map-card");
        await page.locator(".map").getByRole("radio").first().click();
        await cards.first().waitFor();
        assert.deepEqual(await unread(page), []);
        const project = page.locator(".map-frame > code", { hasText: "…" }).first();
        assert.equal(await project.getAttribute("data-tip"), LONG.project);
        // What the window asks with such a path is answered as with any other one.
        await page
          .getByRole("tab", { name: language === "ko" ? "결정" : "Decisions" })
          .first()
          .click();
        await page
          .getByText(LONG.decision[language === "ko" ? 1 : 0])
          .first()
          .waitFor();
        assert.deepEqual(await unread(page), []);
      },
      language,
    );
});

describe("the moment of a picture", { concurrency: 4 }, () => {
  const nothing = (page) => page.locator(".pro").getByText("Nothing to answer").waitFor();
  const stopped = async (page) =>
    assert.match(await track(page, "Add monthly budget limits").innerText(), /Stopped/);
  for (const name of ["pro-ended", "pro-cleared"])
    shows(name, async (page) => {
      await time(page, "14:35");
      await nothing(page);
      await stopped(page);
    });
  shows("pro-ended-narrow", async (page) => {
    await time(page, "14:31");
    await stopped(page);
  });
  for (const name of ["pro-trust", "pro-closing", "pro-settings-general", "pro-settings-about"])
    shows(name, async (page) => {
      await nothing(page);
      assert.equal(await page.locator(".pro .timeline-track[data-waiting]").count(), 0);
    });
  for (const [name, title, says] of [
    ["pro-question", "Add monthly budget limits", /1 min/],
    ["pro-several", "Add monthly budget limits", /1 min/],
    ["pro-text", "Add monthly budget limits", /1 min/],
    ["pro-cursor", "Shorter README examples", /1 min/],
    ["pro-terminal", "Speed up report", /1 min/],
  ])
    shows(name, async (page) => assert.match(await track(page, title).innerText(), says));
  for (const name of ["pro-far", "pro-reading"])
    shows(name, async (page) => {
      await page.getByText("Partial amounts need a place of their own.").waitFor();
      const rows = await page.locator(".pro-panel-side dt").allInnerTexts();
      assert.deepEqual(rows, ["Reason", "Rule"]);
      assert.match(await page.getByRole("tab", { name: "Changes" }).innerText(), /Changes\s*14/);
    });
  shows("pro-talk", async (page) => {
    const said = page.getByRole("list", { name: "Messages" }).getByRole("listitem");
    await said.last().getByText("The end of it.").waitFor();
    assert.equal(await said.count(), 6);
  });
  shows("pro-failed", async (page) => {
    const side = page.locator(".pro-panel-side");
    await side.getByText("Failed after 3 attempts").waitFor();
    for (const name of ["Try again", "Discard"])
      assert.equal(await side.getByRole("button", { name }).isEnabled(), true);
  });
  shows("pro-large", async (page) => {
    await page.getByText("Reading 4,200 of 10,300 files").waitFor();
    // The folders at the top are groups; the one with the agents is open.
    const groups = await page.locator(".map-card").evaluateAll((all) => all.length);
    assert.ok(groups > 40, String(groups));
    assert.equal(await page.locator('.map-card[data-open="c:billing/"]').count(), 1);
    assert.equal(await page.locator('.map-card[data-open="c:src/"]').count(), 0);
  });
  shows("pro-branch", async (page) => {
    const [name, project] = await page
      .getByRole("menuitemcheckbox")
      .locator(".ui-cut")
      .evaluateAll((all) =>
        all.map((one) => {
          const { fontWeight, color } = getComputedStyle(one);
          return { text: one.textContent, bold: Number(fontWeight) >= 600, color };
        }),
      );
    // The branch in front, and quietly the project it is of (section 11.2).
    assert.deepEqual([name.text, name.bold], ["main", true]);
    assert.deepEqual([project.text, project.bold], ["expense-cli", false]);
    assert.notEqual(name.color, project.color);
  });
  shows("pro-changes", async (page) => {
    const side = page.locator(".pro-panel-side");
    await side.getByText("expense add", { exact: true }).last().waitFor();
    assert.ok((await page.locator(".ui-diff-line").count()) > 10);
  });
});
