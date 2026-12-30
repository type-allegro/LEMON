// Builds the page of the parts of git, and shows it in a view of the harness:
//   const view = await openGit(harness, ["commit"], { look: "timeline" });
// Its scripts are served from the address of the harness, below /pages/git/.
import { createHash } from "node:crypto";
import { existsSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import type { Computer } from "../../../shared/bridge.ts";
import { builtPages, ROOT } from "../build.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import type { Sample } from "../sample.ts";
import { SELF } from "../setup/table.ts";
import type { Place } from "./host.ts";
import { pieceOf } from "./states.ts";

const HERE = import.meta.dirname;
const PLACE = "/pages/git/";
const PAGE = "tests/ui/git/index.html";
/** What the page is built of. The tests beside it are not in it. */
const IN_PAGE = ["index.html", "main.tsx", "host.ts", "page.css"];
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
};

/** The name says what went into it: the parts of the app by the name of their own build, and this folder. */
async function buildPage(): Promise<string> {
  const pages = await builtPages();
  const hash = createHash("sha256");
  for (const name of IN_PAGE) {
    const { mtimeMs, size } = statSync(join(HERE, name));
    hash.update(`${name} ${mtimeMs} ${size}\n`);
  }
  const folder = join(pages, "..", `${basename(pages)}-git-${hash.digest("hex").slice(0, 8)}`);
  const isDone = () => existsSync(join(folder, "done"));
  if (isDone()) return folder;
  const mine = `${folder}-${process.pid}`;
  await build({
    root: ROOT,
    configFile: false,
    logLevel: "error",
    plugins: [react()],
    base: "./",
    build: {
      outDir: mine,
      emptyOutDir: true,
      target: "chrome144",
      rolldownOptions: { input: join(ROOT, PAGE) },
    },
  });
  writeFileSync(join(mine, "done"), "");
  try {
    renameSync(mine, folder);
  } catch (error) {
    // Another test file was quicker. Its build is of the same sources.
    if (!isDone()) throw error;
    rmSync(mine, { recursive: true, force: true });
  }
  return folder;
}

let built: Promise<string> | undefined;

/** What stands on the page besides the options of the harness. */
export interface GitOptions extends Omit<OpenOptions, "scene"> {
  look?: "canvas" | "timeline";
  /** The room of each part. */
  width?: number;
  /** What git knows otherwise than the state says, by the name of the state. */
  places?: Record<string, (place: Place) => void>;
  /**
   * The projects are those of this paired computer, and not of the one of the window. A piece has the key
   * of its project then: `commit@h-…` for the state `commit` (ui/state/far.ts).
   */
  there?: Computer;
}

/** Opens the page with these states (states.ts), each in a project of its own. */
export async function openGit(
  harness: Harness,
  states: readonly string[],
  { look = "canvas", width = 420, places = {}, there, ...options }: GitOptions = {},
): Promise<View> {
  const language = options.language ?? "en";
  const pieces = states.map((name) => pieceOf(name, language));
  for (const { id, place } of pieces) places[id]?.(place);
  const view = await harness.open({
    ...{ size: { width: 1000, height: 1000 }, ...options },
    scene: look === "canvas" ? "lite-now" : "pro-now",
    change: (sample) => {
      const [first] = sample.state.projects;
      if (!first) throw new Error("The story has no project");
      const [call] = sample.state.calls;
      const lists = there ? { projects: [], calls: [], requests: [] } : sample.state;
      const { projects, calls: talks }: Pick<Sample["state"], "projects" | "calls"> = lists;
      for (const { id, checks, calls } of pieces) {
        const own = { ...first, id, name: id, root: `/work/${id}`, checks };
        // The window lists a conversation of a paired computer under the project here that is the same
        // repository.
        if (there) sample.state.projects.push({ ...own, id: `here-${id}`, repo: id });
        projects.push(there ? { ...own, repo: id } : own);
        for (const one of calls)
          if (call) talks.push({ ...call, ...one, project: id, conversation: one.id });
      }
      if (there) {
        const state = { ...lists, seq: 1, running: 0, runs: 0, records: null };
        const nothing = { plans: {}, answers: {}, events: {}, stored: {}, words: {}, outputs: {} };
        sample.far = { self: SELF, computers: [{ computer: there, state, ...nothing, has: [] }] };
      }
      options.change?.(sample);
    },
  });
  const { page } = view;
  await page.addInitScript(
    ({ all, room, at }) => {
      window.gitPieces = all.map((piece) => ({ ...piece, id: piece.id + at }));
      window.gitWidth = room;
      window.gitPlaces = Object.fromEntries(all.map(({ id, place }) => [id, place]));
    },
    { all: pieces, room: width, at: there ? `@${there.ref}` : "" },
  );
  const folder = await (built ??= buildPage());
  await page.route(`**${PLACE}**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname).split(PLACE)[1] ?? "";
    const body = await readFile(join(folder, path));
    await route.fulfill({ body, contentType: TYPES[extname(path)] ?? "application/octet-stream" });
  });
  await page.goto(new URL(PLACE + PAGE, page.url()).href);
  await page.locator(".page-git").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return view;
}
