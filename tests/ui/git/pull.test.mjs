// `Pull and push` and the choice of a remote in the line of a push (ui/git/PushLine.tsx, docs/inside.md
// sections 7 and 9.1), alone on a page.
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
const holds = (locator) => locator.evaluate((one) => one.contains(document.activeElement));
const dialog = (page) => page.evaluate(() => window.openedDialog());

const FILES = [
  "src/report/month.ts",
  "src/report/zone.ts",
  "packages/reports/src/components/monthly-summary/__fixtures__/expenses-over-the-turn-of-the-year.json",
];
const BEHIND = {
  en: [
    "origin/main has 3 commits that this folder does not have.",
    "LEMON brings them into main first, then pushes.",
  ],
  ko: [
    "origin/main에 이 폴더에 없는 커밋이 3개 있습니다.",
    "먼저 main 브랜치로 가져온 뒤 푸시합니다.",
  ],
};
const EN = {
  pull: [...BEHIND.en, "Pull and push"],
  "pull-one": [
    "origin/main has 1 commit that this folder does not have.",
    ...["LEMON brings it into main first, then pushes.", "Pull and push"],
  ],
  "pull-nobody": [
    ...BEHIND.en,
    "git has no name or e-mail for a commit here. LEMON keeps them for this repository alone.",
    "Pull and push",
  ],
  "pull-busy": [...BEHIND.en, "Pulling…"],
  "pull-pushing": ["3 commits came into main", "Pushing…"],
  "pull-done": ["3 commits came into main", "Pushed to origin/main"],
  "pull-refused": [
    ...[...BEHIND.en, "origin cannot be reached:"],
    "fatal: unable to access 'https://example.com/team/expense-cli.git/': Could not resolve host",
    "Pull and push",
  ],
  "pull-conflict": [
    "origin/main and main changed the same lines in these files:",
    ...FILES,
    ...["Nothing was changed, and nothing was pushed.", "Start a task for it"],
  ],
};
const KO = {
  pull: [...BEHIND.ko, "풀하고 푸시"],
  "pull-one": [
    "origin/main에 이 폴더에 없는 커밋이 1개 있습니다.",
    ...[BEHIND.ko[1], "풀하고 푸시"],
  ],
  "pull-nobody": [
    ...BEHIND.ko,
    "커밋에 쓸 이름이나 이메일이 git에 없습니다. 입력한 값은 이 저장소에만 저장합니다.",
    "풀하고 푸시",
  ],
  "pull-busy": [...BEHIND.ko, "풀하는 중…"],
  "pull-pushing": ["커밋 3개가 main 브랜치에 들어왔습니다", "푸시하는 중…"],
  "pull-done": ["커밋 3개가 main 브랜치에 들어왔습니다", "origin/main에 푸시했습니다"],
  "pull-conflict": [
    "origin/main 브랜치와 main 브랜치가 다음 파일에서 같은 줄을 변경했습니다:",
    ...FILES,
    ...["아무것도 변경하거나 푸시하지 않았습니다.", "충돌을 해결할 작업 시작"],
  ],
};
describe("every state of a pull is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "pull", { en: EN, ko: KO }),
);
describe("every state of the choice is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "choose", {
    en: {
      choose: [
        "main follows no branch of a remote yet. From this push on it follows its branch on the remote you choose.",
        ...["origin", "Push to origin"],
      ],
      "choose-done": ["Pushed to origin/main"],
      "choose-behind": [
        "origin/main has commits that this folder does not have.",
        ...[BEHIND.en[1], "origin", "Pull and push"],
      ],
    },
    ko: {
      choose: [
        "main 브랜치가 추적하는 원격 브랜치가 아직 없습니다. 푸시하면 선택한 원격 저장소의 브랜치를 추적합니다.",
        ...["origin", "origin에 푸시"],
      ],
      "choose-done": ["origin/main에 푸시했습니다"],
      "choose-behind": [
        "origin/main에 이 폴더에 없는 커밋이 있습니다.",
        ...[BEHIND.ko[1], "origin", "풀하고 푸시"],
      ],
    },
  }),
);

describe("Pull and push", { concurrency: 4 }, () => {
  for (const look of ["canvas", "timeline"])
    test(`brings the commits in and pushes with one press, by keys alone: ${look}`, () =>
      open(["pull"], { look }, async (view, page) => {
        const line = part(page, "pull");
        const heard = await listen(page);
        await line.getByRole("button").focus();
        assert.equal(await focused(page), "Pull and push");
        await page.keyboard.press("Enter");
        await line.getByText("3 commits came into main").waitFor();
        // The clock of the page is not moved: the push waits by itself until it is no double click.
        await line.getByText("Pushed to origin/main").waitFor();
        await heard("3 commits came into main");
        await heard("Pushed to origin/main");
        const [pull, push] = [await sent(view, "git.pull"), await sent(view, "git.push")];
        assert.deepEqual([pull, push], [[{ project: "pull" }], [{ project: "pull" }]]);
        const [[one], [two]] = [await view.calls("git.pull"), await view.calls("git.push")];
        assert.notEqual(one.change, two.change);
        assert.deepEqual(await buttonsOf(line), []);
        assert.ok(await holds(line));
      }));

  test("is what a refused push leads to, and the question has not come back", () =>
    open(["push-behind"], {}, async (view, page) => {
      const line = part(page, "push-behind");
      await line.getByRole("button").focus();
      await page.keyboard.press("Enter");
      await pause(page);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await button(page, "push-behind", "Pull and push").waitFor();
      assert.equal(await focused(page), "Pull and push");
      assert.equal(await line.getByRole("alert").count(), 0);
      // An Enter that is held, or a second press, does nothing yet.
      await page.keyboard.press("Enter");
      await settled(view);
      assert.deepEqual(await sent(view, "git.pull"), []);
      await pause(page);
      await page.keyboard.press("Enter");
      await line.getByText("Pushed to origin/main").waitFor();
      assert.equal((await sent(view, "git.pull")).length, 1);
      assert.equal((await sent(view, "git.push")).length, 2);
    }));

  test("says which of the two it is at, and is pressed once", () =>
    open(["pull-busy"], {}, async (view, page) => {
      const line = part(page, "pull-busy");
      await line.getByRole("button").focus();
      await page.keyboard.press("Enter");
      await button(page, "pull-busy", "Pulling…").waitFor();
      // What waits keeps the focus.
      assert.equal(await focused(page), "Pulling…");
      await pause(page);
      await page.keyboard.press("Enter");
      await settled(view);
      assert.equal((await sent(view, "git.pull")).length, 1);
      assert.equal((await sent(view, "git.push")).length, 0);
      await page.evaluate(() => window.release());
      await line.getByText("Pushed to origin/main").waitFor();
      assert.equal((await sent(view, "git.push")).length, 1);
    }));

  test("asks for the name and the e-mail of a merge commit, and gives them to the pull", () =>
    open(["pull-nobody"], {}, async (view, page) => {
      const line = part(page, "pull-nobody");
      assert.ok(await line.getByRole("button").isDisabled());
      await line.getByRole("textbox", { name: "Name" }).focus();
      await page.keyboard.type("One");
      await page.keyboard.press("Tab");
      await page.keyboard.type("one@example.com");
      await page.keyboard.press("Enter");
      await line.getByText("Pushed to origin/main").waitFor();
      assert.deepEqual(await sent(view, "git.pull"), [
        { project: "pull-nobody", name: "One", email: "one@example.com" },
      ]);
      assert.deepEqual(await sent(view, "git.push"), [{ project: "pull-nobody" }]);
    }));

  test("pushes nothing after a refusal, and can be tried again", () =>
    open(["pull-refused"], {}, async (view, page) => {
      const line = part(page, "pull-refused");
      await line.getByRole("button").click();
      const alert = line.getByRole("alert");
      await alert.waitFor();
      assert.equal((await linesOf(alert))[0], "origin cannot be reached:");
      await pause(page);
      await settled(view);
      assert.deepEqual(await sent(view, "git.push"), []);
      await button(page, "pull-refused", "Pull and push").click();
      await line.getByText("Pushed to origin/main").waitFor();
      assert.equal(await alert.count(), 0);
    }));

  test("shows the push with its reason when only that was refused", () =>
    open(["pull-denied"], {}, async (_view, page) => {
      const line = part(page, "pull-denied");
      await line.getByRole("button").click();
      await line.getByRole("alert").waitFor();
      const lines = await linesOf(line);
      assert.deepEqual(lines.slice(0, 2), [
        "3 commits came into main",
        "origin did not accept the push:",
      ]);
      assert.equal(lines.at(-1), "Push 3 commits to origin/main");
    }));

  test("shows the files of a conflict, and starts a task that names them", () =>
    open(["pull-conflict"], {}, async (view, page) => {
      const line = part(page, "pull-conflict");
      await line.getByRole("button").focus();
      await page.keyboard.press("Enter");
      const card = line.getByRole("group", { name: "Conflict" });
      await card.getByRole("listitem").nth(2).waitFor();
      assert.deepEqual(await card.getByRole("listitem").allInnerTexts(), FILES);
      // The focus is on the card, where it is read from its beginning.
      assert.ok(await card.evaluate((one) => one === document.activeElement));
      await pause(page);
      await settled(view);
      assert.deepEqual(await sent(view, "git.push"), []);
      const asked = (await view.log()).length;
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Start a task for it");
      await page.keyboard.press("Enter");
      assert.deepEqual(await dialog(page), {
        kind: "task",
        words: [
          "Merge origin/main into main and resolve the conflicts.",
          "",
          "Both branches changed the same lines in these files:",
          ...FILES.map((path) => `- ${path}`),
        ].join("\n"),
      });
      assert.equal((await view.log()).length, asked);
    }));
});

describe("the choice of a remote", { concurrency: 4 }, () => {
  test("is a menu with the first one chosen, and the push goes to the chosen one, by keys alone", () =>
    open(["choose"], {}, async (view, page) => {
      const line = part(page, "choose");
      const heard = await listen(page);
      await button(page, "choose", "Remote: origin").focus();
      await page.keyboard.press("Enter");
      const row = (name) => page.getByRole("menuitemcheckbox", { name });
      await row("origin").waitFor();
      assert.equal(await row("origin").getAttribute("aria-checked"), "true");
      assert.equal(await row("upstream").getAttribute("aria-checked"), "false");
      await page.keyboard.press("ArrowDown");
      // The menu moves the focus a moment after the key: Enter before that chooses the first row.
      await page.waitForFunction(() => document.activeElement.textContent.includes("upstream"));
      await page.keyboard.press("Enter");
      const menu = button(page, "choose", "Remote: upstream");
      await menu.waitFor();
      await page.waitForFunction(() =>
        document.activeElement?.getAttribute("aria-label")?.startsWith("Remote"),
      );
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Push to upstream");
      await page.keyboard.press("Enter");
      await line.getByText("Pushed to upstream/main").waitFor();
      await heard("Pushed to upstream/main");
      assert.deepEqual(await sent(view, "git.push"), [{ project: "choose", remote: "upstream" }]);
      assert.ok(await holds(line));
    }));

  test("goes with the pull and the push when that remote has newer commits", () =>
    open(["choose-behind"], {}, async (view, page) => {
      const line = part(page, "choose-behind");
      await button(page, "choose-behind", "Push to origin").click();
      await pause(page);
      await button(page, "choose-behind", "Pull and push").click();
      await line.getByText("Pushed to origin/main").waitFor();
      const asked = { project: "choose-behind", remote: "origin" };
      assert.deepEqual(await sent(view, "git.pull"), [asked]);
      assert.deepEqual(await sent(view, "git.push"), [asked, asked]);
    }));

  test("cuts a long name and has the whole of it as a tip", () =>
    open(["choose-long"], { width: 280 }, async (_view, page) => {
      const name = "team-feature/reports-share-one-way-to-cut-a-month-in-every-time-zone";
      const push = button(page, "choose-long", `Push to ${name}`);
      await push.locator(".git-name").hover();
      await page.locator(".ui-tooltip").getByText(name, { exact: true }).waitFor();
    }));
});
