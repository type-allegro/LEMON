// The commit after an approval of a result that was made on a paired computer (docs/inside.md section 9.3,
// docs/canvas-timeline.md section 15.4): it is that of the folder the result went into.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { AFTER, COMMIT, holdsFocus, PAUSE, REFUSED_HOOK, settled } from "./places.ts";
import { openHarness } from "../harness.ts";
import { approveThere, gitThere, unpushed } from "./places.ts";
import {
  answerThere,
  askedOf,
  AWAY,
  comesBack,
  folder,
  goesAway,
  liveIn,
  NAS,
  pressAll,
  THERE,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const MADE = COMMIT.slice(0, 7);

for (const name of ["canvas", "timeline"]) {
  const place = AFTER[name];
  const box = (page) => page.locator(`${place} [data-git="commit"]`);
  const button = (page, label) => box(page).getByRole("button", { name: label });
  const inPlace = async (options, run) => {
    const approved = await approveThere(harness, name, options);
    try {
      await run(approved, approved.view, approved.view.page);
      assert.deepEqual(approved.view.problems, []);
    } finally {
      await approved.view.close();
    }
  };

  describe(`after an approval there, ${name}`, { concurrency: 3 }, () => {
    test("the news of that computer alone bring the commit of the folder there", () =>
      inPlace({}, async ({ files, run, tell }, view, page) => {
        const [{ to, params }, ...more] = await askedOf(view, "coderun.approve");
        assert.deepEqual([to, params.run, more], [NAS.ref, run, []], "it is applied once");
        await tell();
        await button(page, /^Commit$/).waitFor();
        assert.equal(await box(page).locator(".where").innerText(), "nas");
        const asked = (await askedOf(view, "git.status")).filter(
          (one) => one.params.files.length > 0,
        );
        assert.ok(asked.length > 0);
        for (const one of asked)
          assert.deepEqual(one, { to: NAS.ref, params: { project: THERE, files } });
      }));

    test("it is committed and pushed there, and nothing of it here", () =>
      inPlace({}, async ({ files, tell }, view, page) => {
        await tell();
        const message = await box(page).getByRole("textbox").inputValue();
        await answerThere(view, NAS, gitThere(unpushed(1)));
        await button(page, /^Commit$/).click();
        await box(page).getByText(MADE).waitFor();
        assert.deepEqual(await askedOf(view, "git.commit"), [
          { to: NAS.ref, params: { project: THERE, message, files } },
        ]);
        assert.ok(await holdsFocus(page, place));
        await button(page, "Push 1 commit to origin/main").click();
        await page.waitForTimeout(PAUSE);
        await answerThere(view, NAS, {
          "git.push": { result: { remote: "origin", branch: "main", commits: 1 } },
          ...gitThere(),
        });
        await button(page, /^Push$/).click();
        await box(page).getByText("Pushed to origin/main").waitFor();
        assert.deepEqual(await askedOf(view, "git.push"), [
          { to: NAS.ref, params: { project: THERE } },
        ]);
        // One label for the commit and the push in it.
        assert.equal(await page.locator(`${place} .where`).count(), 1);
      }));

    test("it stays that of the folder once the host there tells of the request no more", () =>
      inPlace(
        // The one that another folder of the repository would be taken for comes first.
        { folders: [folder("p-other", { above: "old" }), folder(THERE, { above: "work" })] },
        async ({ files, tell, forget }, view, page) => {
          await tell();
          await button(page, /^Commit$/).waitFor();
          await forget();
          await button(page, /^Commit$/).click();
          await box(page).getByText(MADE).waitFor();
          const [{ to, params }] = await askedOf(view, "git.commit");
          assert.deepEqual([to, params.project, params.files], [NAS.ref, THERE, files]);
        },
      ));

    test("a commit that is refused says why, and the message stays", () =>
      inPlace({ there: { "git.commit": REFUSED_HOOK } }, async ({ tell }, _view, page) => {
        await tell();
        await box(page).getByRole("textbox").fill("Cut the months");
        await button(page, /^Commit$/).click();
        await box(page).getByRole("alert").getByText("lint-staged").waitFor();
        assert.equal(await box(page).getByRole("textbox").inputValue(), "Cut the months");
      }));

    test("while the computer is away it stands still, and goes on once that is back", () =>
      inPlace({}, async ({ tell }, view, page) => {
        await tell();
        await box(page).getByRole("textbox").fill("Cut the months");
        await goesAway(view, NAS);
        await box(page).getByText(AWAY.en(NAS, "14:56")).waitFor();
        assert.deepEqual(await liveIn(view, `${place} .git`), []);
        await pressAll(view, `${place} .git`);
        await settled(view);
        assert.deepEqual(await askedOf(view, "git.commit"), []);
        await comesBack(view, NAS);
        await settled(view);
        assert.equal(await box(page).getByRole("textbox").inputValue(), "Cut the months");
        await button(page, /^Commit$/).click();
        await box(page).getByText(MADE).waitFor();
        assert.equal((await askedOf(view, "git.commit")).length, 1);
      }));
  });
}
