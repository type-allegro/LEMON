// The workbench of the timeline at a scene of the reference, with the answers the story itself does not
// have: where a check failed, and that the files were put back.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { FlowGraph } from "../../../shared/flow.ts";
import type { Canned } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { momentOf } from "../story/engine.ts";
import { eventsOf } from "../story/events.ts";
import { storyOf } from "../story/host.ts";

export const HERE = "w-expense-cli";
export type Page = View["page"];

export function answersOf(scene: string): Record<string, Canned> {
  const events = eventsOf(momentOf(scene));
  const answers: Record<string, Canned> = { "revert.apply": { result: { files: [] } } };
  // The check that failed names the file whose dates it reads.
  const failed = events.findLast(({ event }) => event.kind === "check" && event.ok === false);
  if (failed)
    answers["check.failed"] = {
      result: {
        ...{ event: failed.event.id, at: failed.event.until },
        tests: [
          {
            ...{ path: "test/csv.test.mjs", title: "csv.test.mjs:29" },
            lines: ["2026-03-04 expected, 2026-03-03 received"],
          },
        ],
      },
    };
  return answers;
}

export interface BenchOptions extends OpenOptions {
  scene: string;
}

/** Waits until the page asks for nothing more: a part of it asks once another one is there. */
export async function settled({ page, log }: Pick<View, "page" | "log">): Promise<void> {
  let [now, before] = [(await log()).length, -1];
  while (now !== before) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    [now, before] = [(await log()).length, now];
  }
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
}

export async function openBench(harness: Harness, options: BenchOptions): Promise<View> {
  const { answers = {}, ...others } = options;
  const view = await harness.open({
    ...others,
    answers: { ...answersOf(options.scene), ...answers },
  });
  await settled(view);
  return view;
}

/** Opens the workbench, and looks for problems of the page at the end. */
export async function withBench(
  harness: Harness,
  options: BenchOptions,
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const view = await openBench(harness, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/** Lets a moment pass on the clock of the page, which the tests hold. */
export const pass = (page: Page, ms: number) => page.waitForTimeout(ms);

// ---- files that can be edited ------------------------------------------------------------------

/** A file as the host gives it. A text is as large as it is, unless the test says another size. */
export interface OnDisk {
  text: string | null;
  size?: number;
}

/** The question for a file as it stands in the folder, and the answer of the host. */
const askFor = (path: string) =>
  `journal.file ${JSON.stringify({ workspace: HERE, path })}` as const;
const answerOf = (path: string, { text, size = Buffer.byteLength(text ?? "") }: OnDisk): Canned => {
  const hash = createHash("sha256")
    .update(text ?? "")
    .digest("hex");
  return { result: { ...{ path, tree: "", text, hash, size } } };
};

/** What the host says of a file that is another one than the view read. */
export const OTHER = {
  en: "This file changed since it was read. Nothing was written.",
  ko: "읽은 뒤에 이 파일이 변경되었습니다. 저장하지 않았습니다.",
};

/**
 * Runs in the page: `file.write` as the host does it (shared/app.ts). It writes only over what was
 * read, and `journal.file` gives the new text afterwards. An answer of the test comes before it.
 */
function writeFiles({ here, refusal }: { here: string; refusal: string }): void {
  const { harness, lemonade } = window;
  const call = lemonade.call.bind(lemonade);
  const bytes = (text: string) => new TextEncoder().encode(text);
  lemonade.call = async (method, params) => {
    if (method !== "file.write" || harness.answers[method]) return call(method, params);
    harness.log.push({ kind: "call", method, params });
    const { path, text, was } = params as Record<string, string>;
    const asked = `journal.file ${JSON.stringify({ workspace: here, path })}`;
    const now = harness.answers[asked] as { result: { hash: string } };
    if (now.result.hash !== was)
      return { ok: false, error: { kind: "stale", message: refusal, code: null } };
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(text!)));
    const hash = [...sum].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const { length: size } = bytes(text!);
    harness.answers[asked] = { result: { ...now.result, text, hash, size } };
    return { ok: true, result: { hash, size } };
  };
}

/** The folder of a test: what stands in a file, and another program that writes one. */
export interface Folder {
  read: (path: string) => Promise<string | null>;
  put: (path: string, file: OnDisk | string) => Promise<void>;
}

/** Opens the workbench with a host that gives the files of the story, and those of the test, to edit. */
export async function withFiles(
  harness: Harness,
  { files = {}, ...options }: BenchOptions & { files?: Record<string, OnDisk | string> },
  run: (page: Page, folder: Folder, view: View) => Promise<unknown>,
): Promise<void> {
  const { scene, language = "en", content = language } = options;
  const { host } = storyOf(scene, content);
  const answers: Record<string, Canned> = {};
  const graph = host.answer("flow.graph", { workspace: HERE }) as { result: FlowGraph };
  for (const { path } of graph.result.nodes) {
    // The story has a text for files, and none for folders.
    const file = host.answer("journal.file", { workspace: HERE, path });
    if (!file || !("result" in file) || !file.result) continue;
    const { text } = file.result as OnDisk;
    answers[askFor(path)] = answerOf(path, { text });
  }
  const asFile = (file: OnDisk | string): OnDisk =>
    typeof file === "string" ? { text: file } : file;
  for (const [path, file] of Object.entries(files))
    answers[askFor(path)] = answerOf(path, asFile(file));
  await withBench(
    harness,
    { ...options, answers: { ...answers, ...options.answers } },
    async (view, page) => {
      await page.evaluate(writeFiles, { here: HERE, refusal: OTHER[language] });
      const folder: Folder = {
        read: (path) =>
          page.evaluate((asked) => {
            const now = window.harness.answers[asked] as { result: { text: string | null } };
            return now.result.text;
          }, askFor(path)),
        put: (path, file) => view.answer(askFor(path), answerOf(path, asFile(file))),
      };
      await run(page, folder, view);
    },
  );
}
