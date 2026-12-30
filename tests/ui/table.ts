// What is compared with the approved drafts, line by line (tests/ui/shots.mjs). This file has the
// base of the window and every whole window. A part of the app has lines of its own, for its pieces
// and its states, in `table.ts` of its folder here.
import type { GitLook } from "../../shared/app.ts";
import { REQUESTS, SHOTS as ASKS, STEPS, WITH_MODES } from "./asks/table.ts";
import { SHOTS as CHANGES } from "./changes/table.ts";
import { SHOTS as CODEMAP } from "./codemap/table.ts";
import { SHOTS as DECISIONS } from "./decisions/table.ts";
import type { OpenOptions, Size, View } from "./harness.ts";
import { SHOTS as LITE_PIECES } from "./lite/table.ts";
import { SHOTS as FRAME } from "./pro/table.ts";
import { SHOTS as SETUP_PIECES } from "./setup/table.ts";
import { SHOTS as START } from "./start/table.ts";
import { SHOTS as TIMELINE } from "./timeline/table.ts";

export interface Shot {
  name: string;
  /** The address of the draft. The app shows the same moment of the same project. */
  draft: string;
  /** Another address of the app, for a state no draft has: `draft` is the nearest one. */
  address?: string;
  /** The window of both. Without one it is that of the draft. */
  size?: Size;
  /** Only this piece of the draft, by its selector. The whole window without one. */
  piece?: string;
  /** The same piece of the app. */
  of?: string;
  /** A part from the page of the parts, in the place of the app. */
  part?: string;
  /** What the made-up host says otherwise than the sample of this address. */
  open?: Pick<OpenOptions, "change" | "answers" | "host" | "settings">;
  /** Lets the app get where the draft is, such as an open menu. */
  before?: (view: View) => Promise<unknown>;
}

const openProjects = ({ page }: View) =>
  page
    .getByRole("button", { name: /expense-cli/ })
    .click()
    .then(() => page.keyboard.press("End"))
    .then(() => page.keyboard.press("ArrowUp"))
    .then(() => page.mouse.move(700, 600));

/** The bar at the top and its menu. */
const SHELL: Shot[] = [
  { name: "shell-lite", draft: "lite:ask", piece: ".title", part: "titleBar", of: ".ui-title" },
  { name: "shell-pro", draft: "pro:ask", piece: ".title", part: "titleBar", of: ".ui-title" },
  {
    name: "shell-lite-small",
    draft: "lite:small",
    piece: ".title",
    part: "titleBar",
    of: ".ui-title",
  },
  {
    name: "shell-pro-small",
    draft: "pro:small",
    piece: ".title",
    part: "titleBar",
    of: ".ui-title",
  },
  { name: "shell-lite-start", draft: "lite:start", piece: ".title", of: ".ui-title" },
  {
    name: "shell-pro-start",
    draft: "pro:first",
    piece: ".title",
    part: "titleBar",
    of: ".ui-title",
  },
  { name: "shell-setup-lite", draft: "setup:mode:lite", piece: ".title", of: ".ui-title" },
  { name: "shell-setup-pro", draft: "setup:mode:pro", piece: ".title", of: ".ui-title" },
  {
    name: "shell-projects",
    draft: "pro:pmenu",
    piece: ".menu",
    part: "titleBar",
    of: ".ui-menu",
    before: openProjects,
  },
];

const part = (name: string, draft: string, piece: string, of: string): Shot => ({
  name: `part-${name}`,
  draft,
  piece,
  part: name,
  of,
});

/** The smallest window. */
const SMALLEST: Size = { width: 480, height: 640 };
/** Only these drafts are drawn for it: the others keep the width they have. */
const SMALL: Shot[] = SHELL.filter(({ name }) => /-(small|projects)$/.test(name)).map((shot) => ({
  ...shot,
  name: `${shot.name.replace("-small", "")}-480x640`,
  size: SMALLEST,
}));

/** Every part that a draft has. */
const PARTS: Shot[] = [
  part("tabs", "pro:ask", ".work .pane > .tabs", ".ui-tabs"),
  part("tabsWaiting", "pro:ask", ".insp .tabs", ".ui-tabs"),
  part("toolRow", "pro:ask", ".tools", ".ui-tools"),
  part("paneHead", "pro:ask", ".tree .ph", ".ui-pane-head"),
  part("commandPro", "pro:ask", ".cmd", ".ui-command"),
  part("commandLite", "lite:ask", ".cmd", ".ui-command"),
  part("factsPro", "pro:ask", ".props", ".ui-facts"),
  part("factsLite", "lite:ask", ".props", ".ui-facts"),
  part("smallDiff", "pro:ask", ".mini", ".ui-small-diff"),
  part("answerPro", "pro:ask", ".acts > :first-child", ".ui-buttons > :first-child"),
  part("answerLite", "lite:ask", ".acts", ".ui-buttons"),
  part("fold", "pro:ask", ".foot", ".ui-fold"),
  part("none", "pro:calm", ".none", ".ui-none"),
  part("subject", "pro:changes", ".obj", ".ui-subject"),
  part("sectionLines", "pro:reach", ".grp", ".ui-section"),
  part("checksLite", "lite:apply", ".oks", ".ui-checks"),
  { ...part("howToCall", "lite:start", ".step.first", ".ui-call"), name: "part-howToCallLite" },
  { ...part("howToCall", "pro:first", ".callin", ".ui-call"), name: "part-howToCallPro" },
  part("dialog", "pro:task", ".dlg > header", ".ui-dialog > header"),
  {
    ...part("dialog", "pro:task", ".dlg > footer", ".ui-dialog > footer"),
    name: "part-dialogFoot",
  },
  part("growField", "lite:pick", ".say", ".ui-field"),
  part("progressBar", "lite:ask", ".bar2", ".ui-bar"),
  part("wordLite", "setup:mode:lite", ".s-card.k-lite .s-name > .word", ".ui-word"),
  part("wordPro", "setup:mode:pro", ".s-card.k-pro .s-name > .word", ".ui-word"),
  part("diffLines", "pro:changes", ".diffs .ln", ".ui-diff-line"),
  part("codeLine", "pro:code", ".sheet .ln", ".ui-diff-line"),
];

/** Both modes have these, drawn after the first drafts. */
const BOTH = [
  ...["lost", "stopped", "ended", "ended:narrow", "cleared", "trust", "versions", "closing"],
  ...["general", "agents", "rules", "data", "about"].map((page) => `settings:${page}`),
  ...["settings:general:narrow", "deny", "always", "question", "several", "text", "cursor"],
  ...["terminal", "long"],
];
/** Every state of a request, in the window of its mode. */
const withRequest = (draft: string): Partial<Shot> => {
  const [mode, view = ""] = draft.split(":");
  const change = REQUESTS[view]?.(mode === "lite" ? "lite" : "pro");
  return { ...(change && { open: { change } }), before: STEPS[view] };
};
const LITE = [
  ...["start", "run", "plan", "ask", "pick", "apply", "grow", "open", "far", "free", "done"],
  ...["small", "at:830", "at:850", "at:867", "at:871", "at:873", "at:878", "at:904", "projects"],
  ...BOTH,
];
const PRO = [
  ...["ask", "two", "first", "calm", "reach", "menu", "pmenu", "task", "code", "rewind"],
  ...["changes", "decisions", "far", "find", "apply", "undo", "small"],
  ...["events", "work", "names", "checks", "nogit", "empty", "reading", "branch"],
  ...BOTH,
];
const SETUP = [
  ...["mode:lite", "mode:pro", "agents:lite", "agents:pro"],
  ...["agents:lite:mixed", "agents:pro:mixed", "agents:lite:files"],
];

/** The parts of the app. Their names begin with the part: `asks-`, `lite-map-`, `setup-`. */
const PIECES = [
  ...[ASKS, LITE_PIECES, SETUP_PIECES, FRAME, CODEMAP, TIMELINE, CHANGES, DECISIONS, START],
].flat();

/**
 * The folder of a new task without a repository, as `pro:nogit`, but with something to leave out of the
 * first commit, and nobody whose commit it is (docs/inside.md section 7). No draft has these fields.
 */
const FIRST_COMMIT: Shot = {
  ...{ name: "pro-first-commit", draft: "pro:nogit" },
  open: {
    answers: {
      "git.look": {
        result: {
          ...{ repository: "none", files: 11_402, bytes: 101_200_000, most: 50_000 },
          folders: [{ name: "node_modules", files: 11_204, bytes: 98_400_000 }],
          ...{ secrets: [".env"], name: null, email: null },
        } satisfies GitLook,
      },
    },
  },
  before: async (view) => {
    await view.pro("openDialog", { kind: "task" });
    await view.page.locator(".git-who").waitFor();
  },
};

/** No draft has the answer that a suggested permission mode adds (7.3 and 7.5). */
const MODES = Object.entries(WITH_MODES).map(([state, change]): Shot => ({
  ...{ name: `pro-${state}-modes`, draft: `pro:${state}` },
  open: { change },
}));

/** Whole windows. A part that needs more than the sample says so in a line with the same name. */
const SCREENS: Shot[] = [
  ...LITE.map((view) => `lite:${view}`),
  ...PRO.map((view) => `pro:${view}`),
  ...SETUP.map((view) => `setup:${view}`),
]
  .map((draft) => ({ name: draft.replaceAll(":", "-"), draft, ...withRequest(draft) }))
  .filter(({ name }) => !PIECES.some((shot) => shot.name === name))
  .concat(FIRST_COMMIT, MODES);

export const TABLE: readonly Shot[] = [...SHELL, ...SMALL, ...PARTS, ...SCREENS, ...PIECES];

/** Every whole window, each once: neither a piece of one nor a part of the page of the parts. */
export const wholeNames: readonly string[] = [
  ...new Set(TABLE.filter((s) => !s.piece && !s.of && !s.part).map(({ name }) => name)),
];

/** What is taken when no name is given: what is built. */
export const BUILT = ["shell-*", "part-*"];

/** The lines whose names are asked for. `part-*` takes all that begin so. */
export function chosen(names: readonly string[]): Shot[] {
  const found = names.map((name) => {
    const lines = TABLE.filter((shot) =>
      name.endsWith("*") ? shot.name.startsWith(name.slice(0, -1)) : shot.name === name,
    );
    if (lines.length === 0) throw new Error(`No line of tests/ui/table.ts is ${name}`);
    return lines;
  });
  return [...new Set(found.flat())];
}
