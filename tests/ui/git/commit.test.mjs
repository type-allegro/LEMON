// The commit of the files of a set (ui/git/CommitBox.tsx, docs/inside.md section 7), alone on a page.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { TEXT_END } from "../keys.ts";
import { FILES, pause, REFUSED, STATES } from "./states.ts";
import {
  buttonsOf,
  focused,
  inEveryState,
  linesOf,
  part,
  sent,
  settled,
  told,
  windows,
} from "./window.mjs";

const open = windows();
const PATHS = FILES.map(({ path }) => path);
const field = (page, state) => part(page, state).getByRole("textbox", { name: "Commit message" });
const button = (page, state) =>
  part(page, state).getByRole("button", { name: "Commit", exact: true });

const LIST = {
  en: [
    "src/report/month.ts",
    "changed",
    "src/report/zone.ts",
    "added",
    "src/old-dates.ts",
    "deleted",
  ],
  ko: [
    "src/report/month.ts",
    "변경됨",
    "src/report/zone.ts",
    "추가됨",
    "src/old-dates.ts",
    "삭제됨",
  ],
};
const HOOK = REFUSED.hook.args.lines
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => line.trim());
const EN = {
  commit: ["3 files", "on main", "Commit"],
  "commit-files": ["3 files", "on main", "Commit", ...LIST.en],
  "commit-nobody": [
    "git has no name or e-mail for a commit here. LEMON keeps them for this repository alone.",
    ...["3 files", "on main", "Commit"],
  ],
  "commit-nothing": ["No changes to commit"],
  "commit-no-repository": ["This folder is not a git repository yet."],
  "commit-merging": [
    ...["3 files", "on main"],
    "A merge is not finished in this folder. Finish or cancel it first.",
  ],
  "commit-hook": [
    "A hook of this repository stopped the commit:",
    ...HOOK,
    ...["3 files", "on main", "Commit"],
  ],
  "commit-busy": ["3 files", "on main", "Committing…"],
  "commit-done": ["4f9b4dd", "3 files", "Push 1 commit to origin/main"],
  "commit-done-files": ["4f9b4dd", "3 files", "Push 1 commit to origin/main", ...LIST.en],
  "commit-done-nowhere": ["4f9b4dd", "3 files", "This repository has no remote."],
  "commit-again": [
    ...["4f9b4dd", "3 files", "Push 1 commit to origin/main"],
    ...["1 file", "on main", "Commit"],
  ],
  "commit-loading": ["Reading git…"],
};
const KO = {
  commit: ["파일 3개", "main 브랜치", "커밋"],
  "commit-files": ["파일 3개", "main 브랜치", "커밋", ...LIST.ko],
  "commit-nobody": [
    "커밋에 쓸 이름이나 이메일이 git에 없습니다. 입력한 값은 이 저장소에만 저장합니다.",
    ...["파일 3개", "main 브랜치", "커밋"],
  ],
  "commit-nothing": ["커밋할 변경이 없습니다"],
  "commit-no-repository": ["이 폴더는 아직 git 저장소가 아닙니다."],
  "commit-hook": [
    "이 저장소의 훅이 커밋을 막았습니다:",
    ...HOOK,
    "파일 3개",
    "main 브랜치",
    "커밋",
  ],
  "commit-busy": ["파일 3개", "main 브랜치", "커밋하는 중…"],
  "commit-done": ["4f9b4dd", "파일 3개", "origin/main에 커밋 1개 푸시"],
  "commit-done-nowhere": ["4f9b4dd", "파일 3개", "이 저장소에는 원격 저장소가 없습니다."],
  "commit-loading": ["git을 읽는 중…"],
};
describe("every state is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "commit", { en: EN, ko: KO }),
);

describe("the commit", { concurrency: 4 }, () => {
  for (const look of ["canvas", "timeline"])
    test(`takes a message of two lines and is pushed after it, by keys alone: ${look}`, () =>
      open(["commit"], { look }, async (view, page) => {
        const box = part(page, "commit");
        await field(page, "commit").focus();
        await page.keyboard.press(TEXT_END);
        await page.keyboard.press("Enter");
        await page.keyboard.type("The three commands share it");
        assert.deepEqual(await sent(view, "git.commit"), []);
        assert.equal(
          await button(page, "commit").getAttribute("aria-keyshortcuts"),
          "Control+Enter",
        );
        await page.keyboard.press("Control+Enter");
        const push = box.getByRole("button", { name: "Push 1 commit to origin/main" });
        await push.waitFor();
        await told(page, "Committed as 4f9b4dd");
        assert.deepEqual(await sent(view, "git.commit"), [
          {
            project: "commit",
            message: "Cut months in one time zone\nThe three commands share it",
            files: PATHS,
          },
        ]);
        assert.equal(await field(page, "commit").count(), 0);
        // The focus went on with the box, and the next stops are the files and the push.
        assert.ok(await box.evaluate((one) => one.contains(document.activeElement)));
        await page.keyboard.press("Tab");
        assert.equal(await focused(page), "3 files");
        await page.keyboard.press("Tab");
        assert.equal(await focused(page), "Push 1 commit to origin/main");
        await page.keyboard.press("Enter");
        await box.getByRole("button", { name: "Cancel" }).waitFor();
        await pause(page);
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        await box.getByText("Pushed to origin/main").waitFor();
        assert.deepEqual(await linesOf(box), ["4f9b4dd", "3 files", "Pushed to origin/main"]);
      }));

  test("has a field that grows from one line to six", () =>
    open(["commit"], {}, async (_view, page) => {
      const heights = [];
      for (let lines = 1; lines <= 8; lines++) {
        await field(page, "commit").fill(Array(lines).fill("line").join("\n"));
        heights.push(await field(page, "commit").evaluate((one) => one.clientHeight));
      }
      const [one] = heights;
      assert.deepEqual(
        heights.map((height) => (height - one) / 20),
        [0, 1, 2, 3, 4, 5, 5, 5],
      );
    }));

  test("unfolds its files, and has the whole of a long path and a long branch as a tip", () =>
    open(["commit-long"], { width: 280 }, async (_view, page) => {
      const box = part(page, "commit-long");
      const count = box.getByRole("button", { name: "2 files" });
      await count.focus();
      await page.keyboard.press("Enter");
      assert.equal(await count.getAttribute("aria-expanded"), "true");
      const list = box.getByRole("list", { name: "Files of the commit" });
      assert.equal(await list.getByRole("listitem").count(), 2);
      const { files, branch } = STATES["commit-long"].status;
      for (const [cut, whole] of [
        [list.locator("[data-tip-cut]").first(), files[0].path],
        [box.locator(".git-branch .git-name"), branch],
      ]) {
        await cut.hover();
        await page.locator(".ui-tooltip").getByText(whole, { exact: true }).waitFor();
      }
      await count.click();
      assert.equal(await list.count(), 0);
    }));

  for (const width of [280, 420, 560])
    test(`has its files, its branch and its button in one line, and a question below it: ${width}`, () => {
      const states = [
        "commit-long",
        "commit-merging-long",
        "commit-done-ask",
        "commit-done-refused",
        "commit-done-behind",
      ];
      return open(states, { width }, async (_view, page) => {
        const box = (state, selector) => part(page, state).locator(selector).first().boundingBox();
        for (const state of states) {
          await STATES[state].act?.(part(page, state));
          await pause(page);
        }
        for (const state of states.slice(0, 2)) {
          const { height } = await box(state, ".git-foot");
          assert.ok(height <= 32, `${state}: ${height}`);
        }
        for (const [state, what] of [
          ["commit-done-ask", ".git-ask"],
          ["commit-done-refused", ".git-refused"],
          ["commit-done-behind", ".git-ask"],
        ]) {
          const [id, below, all] = [
            await box(state, ".git-made > code"),
            await box(state, what),
            await part(page, state).boundingBox(),
          ];
          assert.ok(below.y >= id.y + id.height, state);
          assert.equal(Math.round(below.x), Math.round(all.x), state);
        }
      });
    });

  test("draws 100 files at first, and says how many are not listed", () =>
    open(["commit-many"], {}, async (_view, page) => {
      const box = part(page, "commit-many");
      await box.getByRole("button", { name: "150 files" }).click();
      assert.equal(await box.getByRole("listitem").count(), 100);
      await box.getByRole("button", { name: "Show 30 more" }).click();
      assert.equal(await box.getByRole("listitem").count(), 130);
      await box.getByText("20 more files are not listed").waitFor();
    }));

  test("asks for the name and the e-mail that git does not have, and sends them with it", () =>
    open(["commit-nobody", "commit-no-email"], {}, async (view, page) => {
      const box = part(page, "commit-nobody");
      const text = (state, name) => part(page, state).getByRole("textbox", { name, exact: true });
      await text("commit-nobody", "Name").waitFor();
      assert.ok(await button(page, "commit-nobody").isDisabled());
      await field(page, "commit-nobody").press("Control+Enter");
      await text("commit-nobody", "Name").focus();
      await page.keyboard.type("Two");
      assert.ok(await button(page, "commit-nobody").isDisabled());
      await page.keyboard.press("Tab");
      await page.keyboard.type("two@example.com");
      await page.keyboard.press("Enter");
      await box.locator(".git-made").waitFor();
      await pause(page);
      assert.equal(await text("commit-no-email", "Name").inputValue(), "One");
      await text("commit-no-email", "E-mail").fill("one@example.com");
      await button(page, "commit-no-email").click();
      await part(page, "commit-no-email").locator(".git-made").waitFor();
      const [first, second] = await sent(view, "git.commit");
      assert.deepEqual([first.name, first.email], ["Two", "two@example.com"]);
      assert.deepEqual([second.name, second.email], [undefined, "one@example.com"]);
    }));

  test("shows the lines of a hook as they are, keeps the message and can be tried again", () =>
    open(["commit-hook"], {}, async (view, page) => {
      const box = part(page, "commit-hook");
      await field(page, "commit-hook").fill("Share one way");
      await button(page, "commit-hook").click();
      const lines = box.getByRole("alert").getByRole("group", { name: "Output of git" });
      await lines.waitFor();
      assert.equal(await lines.evaluate((one) => one.textContent), REFUSED.hook.args.lines);
      const style = await lines.evaluate((one) => getComputedStyle(one).fontFamily);
      assert.match(style, /JetBrains Mono/);
      assert.equal(await field(page, "commit-hook").inputValue(), "Share one way");
      await pause(page);
      await button(page, "commit-hook").click();
      await box.locator(".git-made").waitFor();
      const [one, two] = await view.calls("git.commit");
      assert.equal(two.message, "Share one way");
      assert.notEqual(one.change, two.change);
    }));

  test("has no field while nothing differs, and no button where git cannot commit", () =>
    open(["commit-nothing", "commit-merging"], {}, async (view, page) => {
      await part(page, "commit-nothing").getByText("No changes to commit").waitFor();
      assert.equal(await field(page, "commit-nothing").count(), 0);
      await field(page, "commit-merging").press("Control+Enter");
      assert.deepEqual(await buttonsOf(part(page, "commit-merging")), ["3 files"]);
      await settled(view);
      assert.deepEqual(await sent(view, "git.commit"), []);
    }));

  test("keeps the message while the box is hidden, and does not send an empty one", () =>
    open(["commit"], {}, async (view, page) => {
      await field(page, "commit").fill("Share one way");
      await page.evaluate(() => window.showParts(false));
      await field(page, "commit").waitFor({ state: "detached" });
      await page.evaluate(() => window.showParts(true));
      assert.equal(await field(page, "commit").inputValue(), "Share one way");
      await field(page, "commit").fill("");
      assert.ok(await button(page, "commit").isDisabled());
      await field(page, "commit").press("Control+Enter");
      assert.deepEqual(await sent(view, "git.commit"), []);
    }));

  test("keeps the field and its focus when the set gets another file while the person types", () => {
    // The answer about the larger set takes its time.
    const places = { "commit-nobody": ({ next }) => (next["git.status"] = []) };
    return open(["commit-nobody"], { places }, async (view, page) => {
      const box = part(page, "commit-nobody");
      await field(page, "commit-nobody").fill("Share one");
      await page.evaluate(() => {
        const { "commit-nobody": place } = window.gitPlaces;
        place.next["git.status"].push("wait");
        place.status.files.push({ path: "src/new.ts", status: "added" });
        window.putFiles("commit-nobody", [...window.gitPieces[0].files, "src/new.ts"]);
      });
      await box.getByText("Reading git…").waitFor();
      // No number is said that is not known, and nothing is sent meanwhile.
      assert.equal(await box.getByRole("button", { name: /files$/ }).count(), 0);
      await page.keyboard.type(" way");
      await page.keyboard.press("Tab");
      await page.keyboard.type("Two");
      await page.keyboard.press("Tab");
      await page.keyboard.type("two@example.com");
      assert.ok(await button(page, "commit-nobody").isDisabled());
      await page.evaluate(() => window.release());
      await box.getByRole("button", { name: "4 files" }).waitFor();
      await page.keyboard.press("Enter");
      await box.locator(".git-made").waitFor();
      const [{ message, files }] = await sent(view, "git.commit");
      assert.deepEqual([message, files], ["Share one way", [...PATHS, "src/new.ts"]]);
      // Files that share none with these are another set.
      await page.evaluate(() => window.putFiles("commit-nobody", ["src/other.ts"]));
      await box.getByText("No changes to commit").waitFor();
      assert.equal(await box.locator(".git-made").count(), 0);
    });
  });

  test("goes out once while it waits, also when the box is hidden meanwhile", () =>
    open(["commit-busy"], {}, async (view, page) => {
      const box = part(page, "commit-busy");
      await field(page, "commit-busy").press("Control+Enter");
      const busy = box.getByRole("button", { name: "Committing…" });
      await busy.waitFor();
      await pause(page);
      await field(page, "commit-busy").press("Control+Enter");
      await busy.click({ force: true });
      await page.evaluate(() => window.showParts(false));
      await page.evaluate(() => window.showParts(true));
      await busy.waitFor();
      await page.evaluate(() => window.release());
      await box.getByText("4f9b4dd").waitFor();
      assert.equal((await sent(view, "git.commit")).length, 1);
    }));

  test("has the next message ready when files differ again, with one main button at most", () =>
    open(["commit-again"], {}, async (_view, page) => {
      const box = part(page, "commit-again");
      await button(page, "commit-again").click();
      await field(page, "commit-again").waitFor();
      await box.getByRole("button", { name: /^Push 1/ }).click();
      await box.getByRole("button", { name: "Cancel" }).waitFor();
      assert.equal(await box.locator(".kit-btn-dark").count(), 1);
      // The push changes no file, so the field stays while it is asked for.
      await field(page, "commit-again").fill("And its test");
      await pause(page);
      await box.getByRole("button", { name: "Push", exact: true }).click();
      await box.getByText("Pushed to origin/main").waitFor();
      assert.equal(await field(page, "commit-again").inputValue(), "And its test");
    }));

  test("says why git cannot be asked, and asks again", () =>
    open(["commit-unread"], {}, async (_view, page) => {
      const box = part(page, "commit-unread");
      await box.getByRole("alert").waitFor();
      await box.getByRole("button", { name: "Try again" }).press("Enter");
      await field(page, "commit-unread").waitFor();
      assert.equal(await box.getByRole("alert").count(), 0);
    }));
});
