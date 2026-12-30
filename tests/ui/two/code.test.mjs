// The code of two versions: the lines round what differs, and the whole file on request.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { button, card, FILE, RUN, SCENES, VIEWS, withTwo } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Where the code of an agent and its button stand. */
const codeOf = (page, scene, agent) =>
  scene === "lite-two"
    ? card(page, agent)
    : page.getByRole("region", { name: `Code of ${agent}`, exact: true });
const linesOf = (code) => code.locator(".kit-cl-tx").allInnerTexts();

describe("the code", { concurrency: 3 }, () => {
  for (const scene of SCENES) {
    test(`shows what differs, and all of the file on request (${scene})`, () =>
      withTwo(harness, scene, {}, async (view, page) => {
        const code = codeOf(page, scene, "Claude");
        const short = await linesOf(code);
        assert.ok(short.some((line) => line.includes("const [a, b, y] = parts(text)")));
        assert.ok(short.length < 20, `${short.length} lines`);

        await code.getByRole("button", { name: "Full code" }).click();
        const list = code.getByRole("list", { name: "Code of Claude" });
        await list.waitFor();
        // It begins near what differs, and the first line of the file can be scrolled to.
        await code.getByText("const [a, b, y] = parts(text)").waitFor();
        await list.evaluate((one) => one.scrollTo(0, 0));
        await code.locator(".kit-cl-n", { hasText: /^1$/ }).waitFor();
        const count = await list.getByRole("listitem").first().getAttribute("aria-setsize");
        assert.ok(Number(count) > 43, `${count} lines`);
        assert.deepEqual(
          (await view.calls("changes.file")).map(({ path, scope }) => ({ path, scope })),
          [{ path: FILE, scope: { run: RUN } }],
        );

        await code.getByRole("button", { name: "Collapse" }).click();
        assert.deepEqual(await linesOf(codeOf(page, scene, "Claude")), short);
      }));

    test(`has the room of one version at a time (${scene})`, () =>
      withTwo(harness, scene, {}, async (_view, page) => {
        const height = async () =>
          (await page.locator(`${VIEWS[scene].root}-code`).last().boundingBox()).height;
        const before = await height();
        await codeOf(page, scene, "Claude").getByRole("button", { name: "Full code" }).click();
        await page.getByRole("list", { name: "Code of Claude" }).waitFor();
        assert.ok((await height()) > before, "The code has more room");
        assert.equal(await button(page, "Collapse").count(), 1);
      }));

    test(`is that of the places where the host has no text of a version (${scene})`, () =>
      withTwo(
        harness,
        scene,
        { answers: { "changes.file": { error: { kind: "notFound", message: "Gone." } } } },
        async (_view, page) => {
          const code = codeOf(page, scene, "Codex");
          assert.ok((await linesOf(code)).some((line) => line.includes("const [d, m, y]")));
          await code.getByRole("button", { name: "Full code" }).click();
          await code.getByRole("list", { name: "Code of Codex" }).waitFor();
          await code.getByText("const [d, m, y] = parts(text)").waitFor();
        },
      ));
  }
});
