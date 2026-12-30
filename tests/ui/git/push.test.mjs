// The push of a branch (ui/git/PushLine.tsx, docs/inside.md section 7), alone on a page.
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
const button = (page, state, name) => part(page, state).getByRole("button", { name, exact: true });

const EN = {
  push: ["Push 2 commits to origin/main"],
  "push-one": ["Push 1 commit to origin/main"],
  "push-ask": ["Push 2 commits to the branch main of the remote origin?", "Push", "Cancel"],
  "push-ask-first": [
    "Push 2 commits to the branch main of the remote origin?",
    "This branch follows origin/main from then on.",
    ...["Push", "Cancel"],
  ],
  "push-busy": ["Push 2 commits to the branch main of the remote origin?", "Pushing…"],
  "push-done": ["Pushed to origin/main"],
  "push-nothing": ["No commits to push to origin/main"],
  "push-nowhere": ["This repository has no remote."],
  "push-several": [
    "main follows no branch of a remote yet, and this repository has several remotes: origin, upstream.",
  ],
  "push-behind": [
    "origin/main has commits that this folder does not have.",
    "LEMON brings them into main first, then pushes.",
    "Pull and push",
  ],
  "push-unread": ["git is not installed on this computer, or it cannot be started.", "Try again"],
};
const KO = {
  push: ["origin/main에 커밋 2개 푸시"],
  "push-one": ["origin/main에 커밋 1개 푸시"],
  "push-ask": ["원격 저장소 origin의 main 브랜치에 커밋 2개를 푸시할까요?", "푸시", "취소"],
  "push-ask-first": [
    "원격 저장소 origin의 main 브랜치에 커밋 2개를 푸시할까요?",
    "이후 이 브랜치는 origin/main 브랜치를 추적합니다.",
    ...["푸시", "취소"],
  ],
  "push-busy": ["원격 저장소 origin의 main 브랜치에 커밋 2개를 푸시할까요?", "푸시하는 중…"],
  "push-done": ["origin/main에 푸시했습니다"],
  "push-nothing": ["origin/main에 푸시할 커밋이 없습니다"],
  "push-nowhere": ["이 저장소에는 원격 저장소가 없습니다."],
  "push-behind": [
    "origin/main에 이 폴더에 없는 커밋이 있습니다.",
    "먼저 main 브랜치로 가져온 뒤 푸시합니다.",
    "풀하고 푸시",
  ],
};
describe("every state is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "push", { en: EN, ko: KO }),
);

describe("the push", { concurrency: 4 }, () => {
  for (const look of ["canvas", "timeline"])
    test(`asks in its place and pushes with the second press, by keys alone: ${look}`, () =>
      open(["push"], { look }, async (view, page) => {
        const line = part(page, "push");
        await line.getByRole("button").focus();
        await page.keyboard.press("Enter");
        const question = line.getByRole("group", {
          name: "Push 2 commits to the branch main of the remote origin?",
        });
        await question.waitFor();
        // Nothing has the focus that an Enter which is held would press.
        assert.ok(await question.evaluate((one) => one === document.activeElement));
        await page.keyboard.press("Enter");
        assert.deepEqual(await sent(view, "git.push"), []);
        await pause(page);
        await page.keyboard.press("Tab");
        assert.equal(await focused(page), "Push");
        await page.keyboard.press("Enter");
        await line.getByText("Pushed to origin/main").waitFor();
        await told(page, "Pushed to origin/main");
        assert.deepEqual(await sent(view, "git.push"), [{ project: "push" }]);
        assert.deepEqual(await buttonsOf(line), []);
        assert.equal(await page.getByRole("dialog").count(), 0);
        // The focus did not fall out of the line.
        assert.ok(await line.evaluate((one) => one.contains(document.activeElement)));
      }));

  test("is not answered by the second press of a double click", () =>
    open(["push"], {}, async (view, page) => {
      // The clock of the page is not moved here: the presses are as quick as those of a hand.
      const box = await part(page, "push").getByRole("button").boundingBox();
      await page.mouse.dblclick(box.x + 20, box.y + 12);
      await part(page, "push").locator(".git-ask").waitFor();
      await button(page, "push", "Push").click();
      await settled(view);
      assert.deepEqual(await sent(view, "git.push"), []);
      await page.waitForTimeout(750);
      await button(page, "push", "Push").click();
      await part(page, "push").getByText("Pushed to origin/main").waitFor();
      assert.equal((await sent(view, "git.push")).length, 1);
    }));

  test("is not sent after Cancel and after Escape, and the button has the focus again", () =>
    open(["push"], {}, async (view, page) => {
      const line = part(page, "push");
      const rest = line.getByRole("button", { name: "Push 2 commits to origin/main" });
      for (const back of [
        () => page.keyboard.press("Escape"),
        async () => {
          await page.keyboard.press("Tab");
          await page.keyboard.press("Tab");
          assert.equal(await focused(page), "Cancel");
          await page.keyboard.press("Enter");
        },
      ]) {
        await rest.focus();
        await page.keyboard.press("Space");
        await line.locator(".git-ask").waitFor();
        await back();
        await rest.waitFor();
        assert.ok(await rest.evaluate((one) => one === document.activeElement));
        await pause(page);
      }
      assert.deepEqual(await sent(view, "git.push"), []);
    }));

  test("has no button without a remote, with several of them and with nothing to send", () =>
    open(["push-nowhere", "push-several", "push-nothing"], {}, async (_view, page) => {
      await part(page, "push-nowhere").getByText("This repository has no remote.").waitFor();
      await part(page, "push-several")
        .getByText(/several remotes/)
        .waitFor();
      await part(page, "push-nothing")
        .getByText(/No commits to push/)
        .waitFor();
      assert.equal(await page.locator(".page-git").getByRole("button").count(), 0);
    }));

  test("is asked once while the remote takes its time", () =>
    open(["push-busy"], {}, async (view, page) => {
      const line = part(page, "push-busy");
      await line.getByRole("button").click();
      await pause(page);
      await line.getByRole("button", { name: "Push", exact: true }).click();
      const busy = line.getByRole("button", { name: "Pushing…" });
      await busy.waitFor();
      await pause(page);
      await busy.click({ force: true });
      await page.keyboard.press("Escape");
      assert.deepEqual(await buttonsOf(line), ["Pushing…"]);
      assert.equal((await sent(view, "git.push")).length, 1);
      await page.evaluate(() => window.release());
      await line.getByText("Pushed to origin/main").waitFor();
    }));

  test("shows what the remote refused, in its own lines, and can be tried again", () =>
    open(["push-denied"], {}, async (view, page) => {
      const line = part(page, "push-denied");
      const yes = line.getByRole("button", { name: "Push", exact: true });
      await line.getByRole("button").click();
      await pause(page);
      await yes.click();
      const alert = line.getByRole("alert");
      await alert.waitFor();
      const [sentence, first] = await linesOf(alert);
      assert.equal(sentence, "origin did not accept the push:");
      assert.match(first, /^remote: error: GH006/);
      await line.getByRole("button").click();
      // The old reason does not stand beside the question.
      assert.equal(await alert.count(), 0);
      await pause(page);
      await yes.click();
      await line.getByText("Pushed to origin/main").waitFor();
      const [one, two] = (await view.calls("git.push")).map(({ change }) => change);
      assert.notEqual(one, two);
    }));

  test("is off while the host is away", () =>
    open(["push"], {}, async (view, page) => {
      const rest = part(page, "push").getByRole("button");
      await rest.waitFor();
      await view.send({ type: "host", host: { state: "away" } });
      await page.waitForFunction(() => document.querySelector(".git-long:disabled"));
    }));

  test("cuts a long branch and has the whole of it as a tip", () =>
    open(["push-long"], { width: 280 }, async (_view, page) => {
      const rest = part(page, "push-long").getByRole("button");
      const name = "origin/feature/reports-share-one-way-to-cut-a-month-in-every-time-zone";
      assert.equal(await rest.getAttribute("aria-label"), `Push 2 commits to ${name}`);
      await rest.locator(".git-name").hover();
      await page.locator(".ui-tooltip").getByText(name, { exact: true }).waitFor();
    }));
});
