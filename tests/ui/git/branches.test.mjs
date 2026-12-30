// The branches that can be applied (ui/git/BranchList.tsx, docs/inside.md section 9.1), alone on a page.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pause } from "./states.ts";
import {
  buttonsOf,
  focused,
  inEveryState,
  linesOf,
  listen,
  part,
  sent,
  settled,
  windows,
} from "./window.mjs";

const open = windows();
const button = (page, state, name) => part(page, state).getByRole("button", { name, exact: true });
const row = (page, state, name) =>
  part(page, state).getByRole("button", { name: new RegExp(`^${name}`) });
const card = (page, state, name) =>
  part(page, state).getByRole("group", { name: `Preview of ${name}`, exact: true });
const rowsOf = (page, state) => part(page, state).locator(".git-list > li");
const dialog = (page) => page.evaluate(() => window.openedDialog());
const TOPIC = "fix/keep-the-day";
const ZONES = "report/one-zone";
const AGENT = "codex/sort-by-date";

const HEAD = {
  en: ["Branches to apply to main", "Not fetched yet", "Fetch"],
  ko: ["main에 적용할 브랜치", "아직 가져오지 않음", "가져오기"],
};
const ROW = {
  en: [TOPIC, "3 commits", "Keep the day a person typed", "14:08"],
  ko: [TOPIC, "커밋 3개", "Keep the day a person typed", "14:08"],
};
describe("every state of the list is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "branches", {
    en: {
      "branches-none": ["No branch to apply to main.", "Fetched 14:02", "Fetch"],
      branches: [...HEAD.en, ...ROW.en],
      "branches-many": [
        ...["Branches to apply to main", "Fetched 14:02", "Fetch"],
        ...[AGENT, "2 commits", "1 behind", "Sort the list by its dates", "14:28"],
        ...["An agent works here", "Sort the list by date"],
        ...["lemon/run-7-claude", "1 commit", "Write the totals of a year", "14:23"],
        ...["An agent works here", "Totals of a year for the report command"],
        ...ROW.en,
        ...["origin/import-csv", "from origin", "5 commits", "12 behind"],
        ...["Read a CSV of the bank", "Dec 24, 12:50"],
        ...["feature/reports-share-one-way-to-cut-a-month-in-every-time-zone"],
        ...["1,204 commits", "318 behind"],
        "Cut every month in the time zone of the readme, so that the first hours of a month do not fall into the one before",
        "Dec 23, 11:50",
      ],
      "branches-detached": [
        ...["Branches", "Not fetched yet", "Fetch"],
        "No branch is checked out in this folder. Check out a branch first.",
        ...ROW.en,
      ],
      "branches-no-remote": [HEAD.en[0], "This repository has no remote.", ...ROW.en],
      "branches-no-repository": [],
      "branches-fetching": [...HEAD.en.slice(0, 2), "Fetching…", ...ROW.en],
      "branches-fetched-nothing": [
        ...["No branch to apply to main.", "Fetched 14:29", "Nothing new", "Fetch"],
      ],
      "branches-fetch-refused": [
        ...[...HEAD.en, "origin cannot be reached:"],
        "fatal: unable to access 'https://example.com/team/expense-cli.git/': Could not resolve host",
        ...ROW.en,
      ],
      "branches-unread": [
        ...["git is not installed on this computer, or it cannot be started.", "Try again"],
      ],
      "branches-loading": ["Reading the branches…"],
    },
    ko: {
      "branches-none": ["main에 적용할 브랜치가 없습니다.", "14:02에 가져옴", "가져오기"],
      branches: [...HEAD.ko, ...ROW.ko],
      "branches-detached": [
        ...["브랜치", "아직 가져오지 않음", "가져오기"],
        "이 폴더에 체크아웃된 브랜치가 없습니다. 먼저 브랜치를 체크아웃하세요.",
        ...ROW.ko,
      ],
      "branches-no-remote": [HEAD.ko[0], "이 저장소에는 원격 저장소가 없습니다.", ...ROW.ko],
      "branches-fetching": [...HEAD.ko.slice(0, 2), "가져오는 중…", ...ROW.ko],
      "branches-fetched-nothing": [
        ...["main에 적용할 브랜치가 없습니다.", "14:29에 가져옴", "새로운 내용 없음", "가져오기"],
      ],
      "branches-loading": ["브랜치를 읽는 중…"],
    },
  }),
);

const COMMITS = [
  ...["Keep the day a person typed", "Codex", "14:08"],
  ...["Read the day with the clock of the readme", "Claude", "14:01"],
  ...["Give the tests fixed dates", "One", "13:54"],
];
const FILES = {
  en: [
    ...["src/add.ts", "+14", "−6", "src/days.ts", "added", "+41"],
    ...["src/old-dates.ts", "deleted", "−27"],
  ],
  ko: [
    ...["src/add.ts", "+14", "−6", "src/days.ts", "추가됨", "+41"],
    ...["src/old-dates.ts", "삭제됨", "−27"],
  ],
};
const FORWARD = {
  en: [
    ...[...HEAD.en, ...ROW.en, "New commits", ...COMMITS, "Files it changes", ...FILES.en],
    "Applying adds these 3 commits to main as they are, and the files in the folder change with them.",
  ],
  ko: [
    ...[...HEAD.ko, ...ROW.ko, "새 커밋", ...COMMITS, "변경되는 파일", ...FILES.ko],
    "적용하면 이 커밋 3개가 그대로 main 브랜치에 들어가고, 폴더의 파일도 함께 변경됩니다.",
  ],
};
describe("every state of a preview is said and has its room", { concurrency: 4 }, () =>
  inEveryState(
    open,
    "preview",
    {
      en: {
        "preview-changed": [
          ...FORWARD.en,
          "These files have changes that are not committed: src/report/month.ts, README.md. Commit or undo them first.",
          "Apply to main",
        ],
        "preview-off": [
          ...HEAD.en,
          "A merge is not finished in this folder. Finish or cancel it first.",
          ...FORWARD.en.slice(3),
        ],
      },
      ko: {
        "preview-changed": [
          ...FORWARD.ko,
          "커밋하지 않은 변경이 있는 파일이 있습니다: src/report/month.ts, README.md. 먼저 커밋하거나 되돌리세요.",
          "main에 적용",
        ],
      },
    },
    4200,
  ),
);

describe("the list", { concurrency: 4 }, () => {
  test("opens one preview at a time in the place of its row, and sends nothing that changes", () =>
    open(["preview"], {}, async (view, page) => {
      const [topic, run] = [row(page, "preview", TOPIC), row(page, "preview", "lemon/run-7")];
      await topic.focus();
      await page.keyboard.press("Enter");
      await card(page, "preview", TOPIC).waitFor();
      assert.equal(await topic.getAttribute("aria-expanded"), "true");
      // The focus stays on the row, and what it opened comes after it.
      assert.ok(await topic.evaluate((one) => one === document.activeElement));
      await run.click();
      await settled(view);
      assert.equal(await part(page, "preview").locator(".git-preview").count(), 1);
      assert.equal(await topic.getAttribute("aria-expanded"), "false");
      await run.click();
      assert.equal(await part(page, "preview").locator(".git-preview").count(), 0);
      const asked = new Set((await view.log()).map(({ method }) => method));
      for (const method of ["branch.apply", "git.fetch", "git.pull", "git.push"])
        assert.ok(!asked.has(method), method);
    }));

  test("fetches by keys alone, says what came of it, and draws the new branch", () =>
    open(["branches-fetched"], {}, async (view, page) => {
      const fetch = button(page, "branches-fetched", "Fetch");
      const heard = await listen(page);
      await fetch.focus();
      await page.keyboard.press("Enter");
      await row(page, "branches-fetched", "origin/import-csv").waitFor();
      await heard("2 branches changed");
      const lines = await linesOf(part(page, "branches-fetched"));
      assert.deepEqual(lines.slice(1, 4), ["Fetched 14:29", "2 branches changed", "Fetch"]);
      assert.ok(await fetch.evaluate((one) => one === document.activeElement));
      assert.deepEqual(await sent(view, "git.fetch"), [{ project: "branches-fetched" }]);
    }));

  test("waits in its button, and is asked once", () =>
    open(["branches-fetching"], {}, async (view, page) => {
      await button(page, "branches-fetching", "Fetch").click();
      const busy = button(page, "branches-fetching", "Fetching…");
      await busy.waitFor();
      await pause(page);
      await busy.click({ force: true });
      await settled(view);
      assert.equal((await sent(view, "git.fetch")).length, 1);
      await page.evaluate(() => window.release());
      await part(page, "branches-fetching").getByText("Nothing new").waitFor();
    }));

  test("shows eight branches at first, and says how many the host left out", () =>
    open(["branches-more"], {}, async (_view, page) => {
      assert.equal(await rowsOf(page, "branches-more").count(), 8);
      await button(page, "branches-more", "Show 4 more").click();
      assert.equal(await rowsOf(page, "branches-more").count(), 12);
      await part(page, "branches-more").getByText("31 more branches are not listed").waitFor();
    }));

  test("has the whole of a long name and of a long title as a tip", () =>
    open(["branches-many"], { width: 280 }, async (_view, page) => {
      const long = rowsOf(page, "branches-many").nth(4);
      const tip = page.locator(".ui-tooltip");
      await long.locator("code").hover();
      const name = "feature/reports-share-one-way-to-cut-a-month-in-every-time-zone";
      await tip.getByText(name, { exact: true }).waitFor();
      await long.locator(".git-row-last .ui-cut").hover();
      await tip.getByText(/^Cut every month .* into the one before$/).waitFor();
      await long.getByText("318 behind").hover();
      await tip.getByText("main has 318 commits that this branch does not have").waitFor();
    }));
});

describe("Apply", { concurrency: 4 }, () => {
  for (const look of ["canvas", "timeline"])
    test(`applies what the preview showed, by keys alone: ${look}`, () =>
      open(["preview"], { look }, async (view, page) => {
        const heard = await listen(page);
        await row(page, "preview", TOPIC).focus();
        await page.keyboard.press("Enter");
        await card(page, "preview", TOPIC).getByRole("listitem").first().waitFor();
        await page.keyboard.press("Tab");
        for (let i = 0; i < 4 && (await focused(page)) !== "Apply to main"; i += 1)
          await page.keyboard.press("Tab");
        assert.equal(await focused(page), "Apply to main");
        await page.keyboard.press("Enter");
        const came = rowsOf(page, "preview").first();
        await came.getByText("main moved forward by 3 commits").waitFor();
        await heard("main moved forward by 3 commits");
        // What came in has the focus, and the branches below it follow with Tab.
        assert.ok(await came.getByRole("group").evaluate((one) => one === document.activeElement));
        assert.deepEqual(await sent(view, "branch.apply"), [
          { project: "preview", branch: TOPIC, digest: `d-${TOPIC}` },
        ]);
        await settled(view);
        assert.deepEqual(await linesOf(came), [TOPIC, "main moved forward by 3 commits"]);
        await page.keyboard.press("Tab");
        assert.ok(
          await row(page, "preview", "lemon/run-7").evaluate(
            (one) => one === document.activeElement,
          ),
        );
      }));

  test("says after a merge how many commits came in", () =>
    open(["preview-merged"], {}, async (_view, page) => {
      await row(page, "preview-merged", ZONES).click();
      await button(page, "preview-merged", "Apply to main").click();
      await part(page, "preview-merged").getByText("24 commits came into main").waitFor();
    }));

  test("lets nothing else of the list be pressed while it waits", () =>
    open(["preview-busy"], {}, async (view, page) => {
      await row(page, "preview-busy", TOPIC).click();
      await button(page, "preview-busy", "Apply to main").click();
      const busy = button(page, "preview-busy", "Applying…");
      await busy.waitFor();
      assert.ok(await button(page, "preview-busy", "Fetch").isDisabled());
      await pause(page);
      await busy.click({ force: true });
      await row(page, "preview-busy", "lemon/run-7").click({ force: true });
      await settled(view);
      assert.equal(await card(page, "preview-busy", TOPIC).count(), 1);
      assert.equal((await sent(view, "branch.apply")).length, 1);
      await page.evaluate(() => window.release());
      await part(page, "preview-busy").getByText("main moved forward by 3 commits").waitFor();
    }));

  test("shows the branch anew when it moved, and applies only what was shown then", () =>
    open(["preview-moved"], {}, async (view, page) => {
      await row(page, "preview-moved", TOPIC).click();
      const apply = button(page, "preview-moved", "Apply to main");
      await apply.focus();
      await page.keyboard.press("Enter");
      const alert = part(page, "preview-moved").getByRole("alert");
      await alert.waitFor();
      assert.equal(
        await alert.innerText(),
        "A branch changed since the preview. This is how it is now.",
      );
      assert.ok(await apply.evaluate((one) => one === document.activeElement));
      const list = part(page, "preview-moved").getByRole("list", { name: "New commits" });
      assert.equal(await list.getByRole("listitem").count(), 4);
      await pause(page);
      await page.keyboard.press("Enter");
      await part(page, "preview-moved").getByText("main moved forward by 4 commits").waitFor();
      const digests = (await sent(view, "branch.apply")).map(({ digest }) => digest);
      assert.deepEqual(digests, [`d-${TOPIC}`, "d-later"]);
    }));

  test("says why it was refused, and can be tried again", () =>
    open(["preview-refused"], {}, async (view, page) => {
      await row(page, "preview-refused", ZONES).click();
      const apply = button(page, "preview-refused", "Apply to main");
      await apply.click();
      const alert = part(page, "preview-refused").getByRole("alert");
      await alert.waitFor();
      assert.equal((await linesOf(alert))[0], "A hook of this repository stopped the merge:");
      await settled(view);
      assert.equal((await view.calls("branch.preview")).length, 2);
      await pause(page);
      await apply.click();
      await part(page, "preview-refused").getByText("24 commits came into main").waitFor();
    }));

  test("asks once more where an agent works, and Escape and Cancel send nothing", () =>
    open(["preview-agent"], {}, async (view, page) => {
      await row(page, "preview-agent", AGENT).click();
      const apply = button(page, "preview-agent", "Apply to main");
      const question = part(page, "preview-agent").getByRole("group", {
        name: `The agent on ${AGENT} is still working. Apply the commits it has now to main?`,
      });
      for (const back of [
        () => page.keyboard.press("Escape"),
        () => button(page, "preview-agent", "Cancel").press("Enter"),
      ]) {
        await apply.focus();
        await page.keyboard.press("Enter");
        await question.waitFor();
        // An Enter that is held is no answer.
        await page.keyboard.press("Enter");
        await back();
        await question.waitFor({ state: "detached" });
        assert.ok(await apply.evaluate((one) => one === document.activeElement));
        assert.equal(await card(page, "preview-agent", AGENT).count(), 1);
        await pause(page);
      }
      assert.deepEqual(await sent(view, "branch.apply"), []);
      await page.keyboard.press("Enter");
      await question.waitFor();
      await pause(page);
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Apply to main");
      await page.keyboard.press("Enter");
      await part(page, "preview-agent").getByText("2 commits came into main").waitFor();
      assert.equal((await sent(view, "branch.apply")).length, 1);
    }));

  test("asks for the name and the e-mail of a merge commit, and sends them with it", () =>
    open(["preview-nobody"], {}, async (view, page) => {
      await row(page, "preview-nobody", ZONES).click();
      const apply = button(page, "preview-nobody", "Apply to main");
      await apply.waitFor();
      assert.ok(await apply.isDisabled());
      await part(page, "preview-nobody").getByRole("textbox", { name: "Name" }).focus();
      await page.keyboard.type("One");
      await page.keyboard.press("Tab");
      await page.keyboard.type("one@example.com");
      // Escape leaves the field, and the card stays.
      await page.keyboard.press("Escape");
      assert.equal(await card(page, "preview-nobody", ZONES).count(), 1);
      await apply.click();
      await part(page, "preview-nobody").getByText("24 commits came into main").waitFor();
      assert.deepEqual(await sent(view, "branch.apply"), [
        {
          ...{ project: "preview-nobody", branch: ZONES, digest: `d-${ZONES}` },
          ...{ name: "One", email: "one@example.com" },
        },
      ]);
    }));

  test("has no button where nothing can be applied now", () =>
    open(["preview-off"], {}, async (_view, page) => {
      await row(page, "preview-off", TOPIC).click();
      await card(page, "preview-off", TOPIC).getByRole("listitem").first().waitFor();
      const names = await buttonsOf(part(page, "preview-off"));
      assert.ok(!names.some((name) => name.startsWith("Apply")), names.join(" | "));
    }));
});

describe("a conflict", { concurrency: 4 }, () => {
  test("stands in the place of the button, and starts a task with its files", () =>
    open(["preview-conflict"], {}, async (view, page) => {
      await row(page, "preview-conflict", ZONES).click();
      const conflict = part(page, "preview-conflict").getByRole("group", { name: "Conflict" });
      await conflict.waitFor();
      assert.equal(await button(page, "preview-conflict", "Apply to main").count(), 0);
      const files = await conflict.getByRole("listitem").allInnerTexts();
      assert.equal(files.length, 3);
      await conflict.getByText("Nothing was changed.").waitFor();
      const asked = (await view.log()).length;
      await conflict.getByRole("button", { name: "Start a task for it" }).press("Enter");
      const { kind, words } = await dialog(page);
      assert.equal(kind, "task");
      assert.equal(words.split("\n")[0], `Merge ${ZONES} into main and resolve the conflicts.`);
      for (const file of files) assert.ok(words.includes(`- ${file}`), file);
      assert.equal((await view.log()).length, asked);
    }));

  test("that only applying finds takes the place of the button, and has the focus", () =>
    open(
      ["preview-refused"],
      {
        places: {
          "preview-refused": (place) => {
            place.next = {};
            // It is found once the person has seen a preview without it.
            const [first] = place.previews[ZONES];
            place.previews[ZONES] = [
              first,
              { ...first, digest: first.digest, conflicts: ["src/report/month.ts"] },
            ];
          },
        },
      },
      async (_view, page) => {
        await row(page, "preview-refused", ZONES).click();
        await button(page, "preview-refused", "Apply to main").focus();
        await page.keyboard.press("Enter");
        const conflict = part(page, "preview-refused").getByRole("group", { name: "Conflict" });
        await conflict.waitFor();
        assert.deepEqual(await conflict.getByRole("listitem").allInnerTexts(), [
          "src/report/month.ts",
        ]);
        assert.ok(await conflict.evaluate((one) => one === document.activeElement));
        assert.equal(await part(page, "preview-refused").getByRole("alert").count(), 0);
      },
    ));
});
