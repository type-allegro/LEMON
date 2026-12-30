// The repository a folder does not have (ui/git/InitCard.tsx, docs/inside.md section 7), alone on a page.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pause } from "./states.ts";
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
const make = (page, state) =>
  part(page, state).getByRole("button", { name: "Make a repository here" });
const tick = (page, state, name) => part(page, state).getByRole("checkbox", { name });
const done = (page) => page.evaluate(() => window.gitDone);
const SHA = "4f9b4dd8c21e7a90b35d6f1e08a7c3b2d9e4f610";

const LEAVE = {
  en: [
    "Leave out",
    ...["node_modules", "11,204 files", "dist", "86 files", ".env", "may hold a secret"],
    "LEMON writes what is ticked into .gitignore and commits that file too.",
  ],
  ko: [
    "제외",
    ...["node_modules", "파일 11,204개", "dist", "파일 86개", ".env", "비밀 값이 있을 수 있음"],
    "선택한 항목은 .gitignore 파일에 적고, 이 파일도 함께 커밋합니다.",
  ],
};
const EN = {
  init: [
    "LEMON runs git init in this folder and makes one commit of 111 files, 700 KB at most.",
    ...LEAVE.en,
    "Make a repository here",
  ],
  "init-plain": [
    "LEMON runs git init in this folder and makes one commit of 1 file, 2 KB.",
    "Make a repository here",
  ],
  "init-no-files": [
    "LEMON runs git init in this folder and makes a first commit without files.",
    "Make a repository here",
  ],
  "init-empty": [
    "This repository has no commit yet. LEMON makes one of 111 files, 700 KB at most.",
    ...LEAVE.en,
    "Make a repository here",
  ],
  "init-many": [
    "LEMON runs git init in this folder and makes one commit of 61,204 files, 1.2 GB.",
    "11,204 files too many. A first commit takes 50,000 at most.",
  ],
  "init-has-commit": ["This folder is a repository with a commit already.", "Try again"],
  "init-done": ["Made a repository with the branch main and one commit of 112 files."],
};
const KO = {
  init: [
    "LEMON이 이 폴더에서 git init 명령을 실행하고 파일 111개(최대 700 KB)로 첫 커밋을 만듭니다.",
    ...LEAVE.ko,
    "여기에 저장소 만들기",
  ],
  "init-no-files": [
    "LEMON이 이 폴더에서 git init 명령을 실행하고 파일 없는 첫 커밋을 만듭니다.",
    "여기에 저장소 만들기",
  ],
  "init-empty": [
    "이 저장소에는 아직 커밋이 없습니다. LEMON이 파일 111개(최대 700 KB)로 첫 커밋을 만듭니다.",
    ...LEAVE.ko,
    "여기에 저장소 만들기",
  ],
  "init-many": [
    "LEMON이 이 폴더에서 git init 명령을 실행하고 파일 61,204개(1.2 GB)로 첫 커밋을 만듭니다.",
    "파일이 11,204개 초과되었습니다. 첫 커밋에는 50,000개까지 넣을 수 있습니다.",
  ],
  "init-done": ["main 브랜치로 저장소를 만들고 파일 112개를 커밋했습니다."],
};
describe("every state is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "init", { en: EN, ko: KO }),
);

describe("the repository", { concurrency: 4 }, () => {
  for (const look of ["canvas", "timeline"])
    test(`is made without what is ticked, by keys alone: ${look}`, () =>
      open(["init"], { look }, async (view, page) => {
        const card = part(page, "init");
        for (const name of ["node_modules", "dist", ".env"])
          assert.ok(await tick(page, "init", name).isChecked(), name);
        await tick(page, "init", "node_modules").focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Space");
        assert.equal(await tick(page, "init", ".env").isChecked(), false);
        // The size is known again when no file is left out for its name.
        const [first] = await linesOf(card);
        assert.match(first, /one commit of 112 files, 700 KB\.$/);
        await page.keyboard.press("Tab");
        assert.equal(await focused(page), "Make a repository here");
        await page.keyboard.press("Enter");
        await card.getByText(/^Made a repository/).waitFor();
        await told(page, "First commit made");
        assert.deepEqual(await sent(view, "git.init"), [
          { root: "/work/init", ignore: ["node_modules", "dist"] },
        ]);
        assert.deepEqual(await done(page), [SHA]);
        assert.deepEqual(await linesOf(card), [
          "Made a repository with the branch main and one commit of 113 files.",
        ]);
        assert.ok(await card.evaluate((one) => one.contains(document.activeElement)));
      }));

  test("has no button while there are too many files, and has one again below the limit", () => {
    const places = { init: ({ look }) => (look.most = 5000) };
    return open(["init", "init-many"], { places }, async (view, page) => {
      await make(page, "init").waitFor();
      await tick(page, "init", "node_modules").click();
      const over = part(page, "init").getByRole("status");
      await over.waitFor();
      assert.equal(
        await over.innerText(),
        "6,315 files too many. A first commit takes 5,000 at most.",
      );
      assert.deepEqual(await buttonsOf(part(page, "init")), []);
      await tick(page, "init", "node_modules").click();
      await make(page, "init").waitFor();
      assert.deepEqual(await buttonsOf(part(page, "init-many")), []);
      assert.deepEqual(await sent(view, "git.init"), []);
    });
  });

  test("asks for the name and the e-mail that git does not have", () =>
    open(["init-nobody"], {}, async (view, page) => {
      await make(page, "init-nobody").waitFor();
      assert.ok(await make(page, "init-nobody").isDisabled());
      await part(page, "init-nobody").getByRole("textbox", { name: "Name" }).focus();
      await page.keyboard.type("Two");
      await page.keyboard.press("Tab");
      await page.keyboard.type("two@example.com");
      await page.keyboard.press("Enter");
      await part(page, "init-nobody")
        .getByText(/^Made a repository/)
        .waitFor();
      const [{ name, email }] = await sent(view, "git.init");
      assert.deepEqual([name, email], ["Two", "two@example.com"]);
    }));

  test("goes out once while it waits, and nothing can be ticked meanwhile", () =>
    open(["init-busy"], {}, async (view, page) => {
      await make(page, "init-busy").click();
      const busy = part(page, "init-busy").getByRole("button", { name: "Making the repository…" });
      await busy.waitFor();
      await pause(page);
      await busy.click({ force: true });
      assert.ok(await tick(page, "init-busy", "dist").isDisabled());
      assert.equal((await sent(view, "git.init")).length, 1);
      assert.deepEqual(await done(page), []);
      await page.evaluate(() => window.release());
      await part(page, "init-busy")
        .getByText(/^Made a repository/)
        .waitFor();
      assert.deepEqual(await done(page), [SHA]);
    }));

  test("keeps the ticks when git could not make it, says why and can be tried again", () =>
    open(["init-refused"], {}, async (view, page) => {
      const card = part(page, "init-refused");
      await tick(page, "init-refused", "dist").click();
      await make(page, "init-refused").click();
      await card.getByRole("alert").waitFor();
      assert.deepEqual(await linesOf(card.getByRole("alert")), [
        "git could not make the repository:",
        "fatal: cannot mkdir .git: Permission denied",
      ]);
      await settled(view);
      assert.equal(await tick(page, "init-refused", "dist").isChecked(), false);
      assert.deepEqual(await done(page), []);
      await pause(page);
      await make(page, "init-refused").click();
      await card.getByText(/^Made a repository/).waitFor();
      const asked = await sent(view, "git.init");
      assert.deepEqual(asked[0], asked[1]);
      assert.deepEqual(asked[1].ignore, ["node_modules", ".env"]);
    }));

  test("says only the first commit of a repository that has none", () =>
    open(["init-empty"], {}, async (_view, page) => {
      await make(page, "init-empty").click();
      const card = part(page, "init-empty");
      await card.getByText(/^Made the first commit/).waitFor();
      assert.deepEqual(await linesOf(card), ["Made the first commit on main, with 112 files."]);
    }));
});
