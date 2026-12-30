// What the changes of the timeline have of the folder of a paired computer (docs/inside.md section 9.3,
// docs/canvas-timeline.md section 15.4): the line of its push and the list of its branches, below those of
// the folder here, for as long as they have something to say.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { act } from "../git/branch-places.ts";
import { ahead, lookAt, openSet, PAUSE, refusing, says, settled, SLIM } from "../git/places.ts";
import { REFUSED } from "../git/states.ts";
import { focused } from "../git/window.mjs";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { chosen } from "../tabs/open.ts";
import { gitThere, listThere, openChangesWith, unpushed } from "./places.ts";
import {
  answerThere,
  askedOf,
  askedThere,
  AWAY,
  comesBack,
  folder,
  goesAway,
  having,
  HERE,
  liveIn,
  LONG,
  NAS,
  pressAll,
  putThere,
  THERE,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const TOPIC = "fix/keep-the-day";
const PULLED = {
  result: {
    ...{ branch: "origin/main", into: "main", how: "merge", commit: "m", commits: 3 },
    ...{ files: [], moreFiles: 0 },
  },
};
const pushOf = (page, name = "nas") => page.getByRole("group", { name: `Push on ${name}` });
const listOf = (page, name = "nas") => page.getByRole("group", { name: `Branches on ${name}` });
const inTab = async (there, options, run) => {
  const view = await openChangesWith(harness, there, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};

describe("the push of the folder there", { concurrency: 4 }, () => {
  test("stands below the lines of this folder, asks once and goes to its host", () =>
    inTab([having(NAS, gitThere(unpushed(2)))], { answers: says(ahead(1)) }, async (view, page) => {
      await pushOf(page).waitFor();
      const parts = await page
        .locator(".tl-detail-side .git[role=group]:not(.git .git)")
        .evaluateAll((all) => all.map((one) => one.ariaLabel));
      assert.deepEqual(parts, ["Commit", "Branches", "Push on nas"]);
      assert.equal(await pushOf(page).locator(".where").innerText(), "nas");
      await pushOf(page).getByRole("button", { name: "Push 2 commits to origin/main" }).click();
      await pushOf(page)
        .getByText(/^Push 2 commits to the branch/)
        .waitFor();
      assert.deepEqual(await askedOf(view, "git.push"), []);
      await page.waitForTimeout(PAUSE);
      await answerThere(view, NAS, {
        "git.push": { result: { remote: "origin", branch: "main", commits: 2 } },
        ...gitThere(),
      });
      await pushOf(page).getByRole("button", { name: "Push", exact: true }).click();
      await pushOf(page).getByText("Pushed to origin/main").waitFor();
      assert.deepEqual(await askedOf(view, "git.push"), [
        { to: NAS.ref, params: { project: THERE } },
      ]);
      // The folder here still has its commit to push.
      await page.getByRole("button", { name: "Push 1 commit to origin/main" }).waitFor();
    }));

  test("pulls and pushes there where the remote has newer commits", () =>
    inTab([having(NAS, gitThere(unpushed(2, 3)))], {}, async (view, page) => {
      await pushOf(page).getByText("origin/main has 3 commits that this folder").waitFor();
      await answerThere(view, NAS, {
        "git.pull": PULLED,
        "git.push": { result: { remote: "origin", branch: "main", commits: 3 } },
        ...gitThere(),
      });
      await pushOf(page).getByRole("button", { name: "Pull and push" }).click();
      await pushOf(page).getByText("Pushed to origin/main").waitFor();
      for (const method of ["git.pull", "git.push"])
        assert.deepEqual(await askedOf(view, method), [
          { to: NAS.ref, params: { project: THERE } },
        ]);
    }));

  test("says why it was refused, in red, and can be tried again", () =>
    inTab(
      [having(NAS, { ...gitThere(unpushed(2)), "git.push": refusing(REFUSED.denied) })],
      {},
      async (_view, page) => {
        await pushOf(page).getByRole("button").click();
        await page.waitForTimeout(PAUSE);
        await pushOf(page).getByRole("button", { name: "Push", exact: true }).click();
        await pushOf(page).getByRole("alert").getByText("GH006").waitFor();
        await pushOf(page)
          .getByRole("button", { name: /^Push 2 commits/ })
          .waitFor();
      },
    ));

  test("a conflict there names its files, and starts no task here", () =>
    inTab(
      [
        having(NAS, {
          ...gitThere(unpushed(2, 3)),
          "git.pull": refusing(REFUSED.conflicts),
          "branch.preview":
            listThere("preview-conflict")[
              `branch.preview ${JSON.stringify({ project: THERE, branch: "report/one-zone" })}`
            ],
        }),
      ],
      {},
      async (view, page) => {
        await pushOf(page).getByRole("button", { name: "Pull and push" }).click();
        await pushOf(page).getByText("New tasks start only in the folders").waitFor();
        await pushOf(page).locator(".git-clash li").nth(2).waitFor();
        assert.equal(await pushOf(page).getByRole("button").count(), 0);
        assert.deepEqual(await askedThere(view, "branch.preview"), [
          { project: THERE, branch: "origin/main" },
        ]);
      },
    ));
});

describe("the branches of the folder there", { concurrency: 4 }, () => {
  test("are listed, looked at and applied there", () =>
    inTab([having(NAS, listThere("preview"))], {}, async (view, page) => {
      const list = listOf(page);
      await list.getByRole("button", { name: new RegExp(`^${TOPIC}`) }).click();
      await list
        .getByRole("group", { name: `Preview of ${TOPIC}` })
        .locator(".git-one")
        .first()
        .waitFor();
      assert.deepEqual(await askedOf(view, "branch.preview"), [
        { to: NAS.ref, params: { project: THERE, branch: TOPIC } },
      ]);
      assert.deepEqual(await askedOf(view, "branch.apply"), [], "a preview changes nothing");
      await answerThere(view, NAS, gitThere(unpushed(3)));
      await list.getByRole("button", { name: "Apply to main" }).evaluate((one) => {
        one.click();
        one.click();
      });
      await list.getByText("main moved forward by 3 commits").waitFor();
      const [{ to, params }, ...more] = await askedOf(view, "branch.apply");
      assert.deepEqual([to, params.project, params.branch], [NAS.ref, THERE, TOPIC]);
      assert.ok(params.digest);
      assert.deepEqual(more, [], "an approval is applied once");
      // The commits that came in can be pushed there now.
      await pushOf(page).getByRole("button", { name: "Push 3 commits to origin/main" }).waitFor();
    }));

  test("Fetch asks the remote from there, and says so when nothing is new", () =>
    inTab([having(NAS, listThere("branches"))], {}, async (view, page) => {
      await listOf(page).getByRole("button", { name: /^fix/ }).waitFor();
      await answerThere(view, NAS, gitThere());
      await listOf(page).getByRole("button", { name: "Fetch" }).click();
      await listOf(page).getByText("No branch to apply to main.").waitFor();
      await listOf(page).getByText("Nothing new").waitFor();
      assert.deepEqual(await askedOf(view, "git.fetch"), [
        { to: NAS.ref, params: { project: THERE } },
      ]);
    }));

  test("are asked for again at the news of that computer", () =>
    inTab([having(NAS, gitThere())], {}, async (view, page) => {
      assert.equal(await page.locator(".git .where").count(), 0);
      await putThere(view, NAS, {
        answers: { ...listThere("branches"), ...gitThere(unpushed(1)) },
      });
      await pushOf(page).waitFor();
      assert.equal(await listOf(page).count(), 0);
      await putThere(view, NAS, { answers: listThere("branches") });
      await listOf(page).getByRole("button", { name: /^fix/ }).waitFor();
    }));
});

describe("a computer with nothing to say", { concurrency: 4 }, () => {
  test("has no part and leaves no gap", () =>
    inTab([having(NAS, gitThere())], {}, async (view, page) => {
      assert.ok((await askedThere(view, "git.status")).length > 0);
      const shown = await page
        .locator(".tl-detail-side > :is(.tl-git, .tl-branches)")
        .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height > 0));
      assert.deepEqual(shown, [true, true, false, false]);
    }));

  test("nor has one that works in another repository, or was never reached", () =>
    inTab(
      [
        having(NAS, gitThere(unpushed(2)), { projects: [folder(THERE, { repo: "a".repeat(40) })] }),
        having({ ...LONG, state: "away" }, gitThere(unpushed(2))),
      ],
      {},
      async (view, page) => {
        assert.equal(await page.locator(".git .where").count(), 0);
        assert.deepEqual(await askedThere(view, "git.status"), []);
        assert.deepEqual(await askedThere(view, "git.status", LONG), []);
      },
    ));

  test("at an earlier moment nothing of git is there, and now it is there again", () =>
    inTab([having(NAS, { ...listThere("branches"), ...{} })], {}, async (view, page) => {
      await listOf(page).waitFor();
      await lookAt(view, time(36));
      assert.equal(await page.locator(".git").count(), 0);
      await chosen(view, { at: null });
      await listOf(page).waitFor();
    }));
});

describe("several folders", { concurrency: 4 }, () => {
  test("each computer has its own lines, and each press goes to its own host", () =>
    inTab(
      [having(NAS, gitThere(unpushed(1))), having(LONG, gitThere(unpushed(4)))],
      {},
      async (view, page) => {
        await pushOf(page, LONG.name).getByRole("button").click();
        await page.waitForTimeout(PAUSE);
        await answerThere(view, LONG, {
          "git.push": { result: { remote: "origin", branch: "main", commits: 4 } },
          ...gitThere(),
        });
        await pushOf(page, LONG.name).getByRole("button", { name: "Push", exact: true }).click();
        await pushOf(page, LONG.name).getByText("Pushed to").waitFor();
        assert.deepEqual(
          (await askedOf(view, "git.push")).map(({ to }) => to),
          [LONG.ref],
        );
        await pushOf(page).getByRole("button", { name: "Push 1 commit to origin/main" }).waitFor();
      },
    ));

  test("two of one computer are named, and each is asked under its own ID", () =>
    inTab(
      [
        having(
          NAS,
          { ...gitThere(unpushed(2)) },
          {
            projects: [
              folder(THERE, { above: "work" }),
              folder("p-old", { name: "expense-cli", above: "old" }),
            ],
          },
        ),
      ],
      {},
      async (view, page) => {
        const work = pushOf(page, "nas, expense-cli (work)");
        await work.waitFor();
        await pushOf(page, "nas, expense-cli (old)").waitFor();
        const asked = (await askedThere(view, "git.status")).map(({ project }) => project);
        assert.deepEqual([...new Set(asked)].sort(), ["p-expenses", "p-old"]);
      },
    ));
});

describe("while the computer is away", { concurrency: 4 }, () => {
  test("what was read last stays without colour, says since when, and nothing can be pressed", () =>
    inTab(
      [having(NAS, { ...listThere("preview"), ...gitThere(unpushed(2)), ...listThere("preview") })],
      {},
      async (view, page) => {
        await act(view, "branches");
        await putThere(view, NAS, {
          answers: { "git.status": gitThere(unpushed(2))["git.status"] },
        });
        await pushOf(page).waitFor();
        await listOf(page).getByRole("button", { name: /^fix/ }).click();
        await listOf(page).locator(".git-preview .git-one").first().waitFor();
        await settled(view);
        await goesAway(view, NAS);
        for (const one of [pushOf(page), listOf(page)]) {
          await one.getByText(AWAY.en(NAS)).waitFor();
          assert.equal(await one.evaluate((box) => getComputedStyle(box).filter), "grayscale(1)");
        }
        await listOf(page).locator(".git-preview .git-one").first().waitFor();
        assert.deepEqual(await liveIn(view, ".git[data-away]"), []);
        const before = (await view.log()).filter(({ computer }) => computer).length;
        await pressAll(view, ".git[data-away]");
        await settled(view);
        assert.equal((await view.log()).filter(({ computer }) => computer).length, before);
        // This computer goes on: its own list can be fetched.
        await page
          .getByRole("group", { name: "Branches", exact: true })
          .getByRole("button")
          .click();
        assert.deepEqual(await askedOf(view, "git.fetch"), [
          { to: null, params: { project: HERE } },
        ]);
        await comesBack(view, NAS);
        await settled(view);
        assert.equal(await page.locator(".git[data-away]").count(), 0);
        await listOf(page).getByRole("button", { name: "Apply to main" }).waitFor();
      },
    ));
});

describe("by keys alone and in a narrow window", { concurrency: 4 }, () => {
  test("a branch there is opened and applied", () =>
    inTab([having(NAS, listThere("preview"))], {}, async (view, page) => {
      const row = listOf(page).getByRole("button", { name: new RegExp(`^${TOPIC}`) });
      await listOf(page).getByRole("button", { name: "Fetch" }).focus();
      await page.keyboard.press("Tab");
      assert.match(await focused(page), new RegExp(`^${TOPIC}`));
      await page.keyboard.press("Enter");
      await listOf(page).getByRole("button", { name: "Apply to main" }).waitFor();
      assert.equal(await row.getAttribute("aria-expanded"), "true");
      for (let i = 0; i < 6 && (await focused(page)) !== "Apply to main"; i += 1)
        await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Apply to main");
      await page.keyboard.press("Enter");
      await listOf(page).getByText("main moved forward by 3 commits").waitFor();
      assert.equal((await askedThere(view, "branch.apply")).length, 1);
      assert.equal(await focused(page), TOPIC);
    }));

  test("nothing goes over the edge with a long name", () =>
    inTab([having(LONG, listThere("preview"))], { size: SLIM }, async (_view, page) => {
      await listOf(page, LONG.name).scrollIntoViewIfNeeded();
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= SLIM.width);
      const [name, list] = await Promise.all(
        [listOf(page, LONG.name).locator(".where"), listOf(page, LONG.name)].map((one) =>
          one.boundingBox(),
        ),
      );
      assert.ok(name.x + name.width <= list.x + list.width + 1);
    }));

  test("the sets here are committed here, whatever a paired computer has", () =>
    inTab([having(NAS, gitThere(unpushed(2)))], {}, async (view, page) => {
      const { files } = await openSet(view, "14:23");
      await page
        .getByRole("group", { name: "Commit", exact: true })
        .getByRole("button", { name: /^Commit$/ })
        .click();
      await page.locator(".git-made").waitFor();
      const [{ to, params }] = await askedOf(view, "git.commit");
      assert.deepEqual([to, params.project, params.files], [null, HERE, files]);
    }));
});
