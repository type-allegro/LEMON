// Every function a person has in the window, each with the keys that lead to it from a window that has
// just opened (docs/desktop.md section 15.4). `trees-en.test.mjs` holds the list whole: a control of a
// window in tests/ui/table.ts that no line names fails it. `ways-*.test.mjs` go every way.
import type { Canned } from "../bridge.ts";
import { withOlder } from "../decisions/states.ts";
import type { OpenOptions, View } from "../harness.ts";
import { COPY } from "../keys.ts";
import type { ApprovalRule } from "../../../shared/session.ts";
import { ruleOf, type Sample } from "../sample.ts";
import {
  BROKEN,
  computersAt,
  failedFiles,
  NEWER,
  nowOf,
  offerNow,
  pairProjects,
  PART,
  REMOVAL,
  SETTINGS,
  tellComputers,
  WITH_REPOSITORIES,
} from "../setup/table.ts";
import { REQUESTS, WITH_MODES } from "../asks/table.ts";
import { TABLE } from "../table.ts";
import {
  article,
  backTo,
  banner,
  button,
  checkbox,
  choice,
  combobox,
  dialog,
  down,
  group,
  heading,
  into,
  item,
  list,
  listbox,
  menu,
  menuitem,
  option,
  press,
  radio,
  region,
  right,
  row,
  separator,
  side,
  slider,
  tab,
  table,
  tabTo,
  textbox,
  toggle,
  toolbar,
  tree,
  treeitem,
  type Line,
  type Step,
  type Thing,
} from "./line.ts";

type Change = NonNullable<OpenOptions["change"]>;
const done = (result: object = {}): Canned => ({ result });
/** The state of a whole window of the table. */
const openOf = (name: string): Line["open"] => TABLE.find((shot) => shot.name === name)?.open;
const coded = (text: string) => ({ code: "x", args: {}, text });

// ---- the parts of the window --------------------------------------------------------------------

const BAR = banner("Title bar");
const FILES = region("Files");
const VIEWS = region("Views");
const SIDE = region("Requests and properties");
const TIMELINE = region("Timeline");
const PLAN = region("Plan");
const ASKS = /^Requests/;
const TREE = tree("Files");
const MAP = tree("Map of the code");
const EVENTS = listbox("Events");
const PROJECT = button(/^Project: /, { in: BAR });
const SETTINGS_DIALOG = dialog("Settings");
const NO_TREE = "Below 760 pixels the window has one row of tabs and no file tree (12.1)";
const NO_SIDE = "Below 760 pixels the panels are tabs, and nothing of them is folded (12.1)";
const NO_MAP = "Below 760 pixels the plan is a list and not a map (11.8)";
const NO_ZOOM = "Below 760 pixels the bar of the timeline has no room for it; + and − zoom (12.1)";

/** To a tab of the centre. Its place in the row differs by width, so it is gone from the first. */
const SHOWN = tab(/./, { in: VIEWS, selected: true });
const toTab = (name: string | RegExp): Step[] => [
  into(VIEWS),
  tabTo(SHOWN),
  "Home",
  right(tab(name, { in: VIEWS })),
];
/**
 * To what is selected, a set, a decision or work: a panel of its own, or a tab that stands beside the
 * requests while something is selected (12.1).
 */
const toProperties: Step = {
  wide: [into(SIDE)],
  narrow: [into(VIEWS), tabTo(SHOWN), { to: tab("Properties", { in: VIEWS }), by: "ArrowLeft" }],
};
/** The part of the window that has them. */
const PROPERTIES_IN = region(/^(Requests and properties|Views)$/);
const MAP_TAB = toTab("Map");
const CHANGES_TAB = toTab(/^Changes/);
const DECISIONS_TAB = toTab(/^Decisions/);

const toTree: Step[] = [into(FILES), tabTo(TREE)];
const toMap: Step[] = [...MAP_TAB, into(VIEWS), tabTo(MAP)];
/** The map in the window that has it on screen at once. */
const onMap: Step[] = [into(VIEWS), tabTo(MAP)];
const STORE = treeitem(/^store\.mjs/, { in: TREE });
const toStore: Step[] = [...toTree, "Home", down(STORE)];
/** The menu of a file is named by it (15.4). A menu without a name is told by `heard.test.mjs`. */
const FILE_MENU = menu(/^$|\.mjs$/);
const inFileMenu = (name: string | RegExp): Step[] => [
  ...toStore,
  "Shift+F10",
  { see: FILE_MENU },
  down(menuitem(name, { in: FILE_MENU })),
];
const GIVE = menu("Give a task");
const FINDER = combobox("Find files, tasks, commands");
const find = (words: string, to: Thing): Step[] => [
  "Control+k",
  { see: FINDER },
  { type: words },
  { see: to },
  down(to),
  "Enter",
];

// ---- the title bar ------------------------------------------------------------------------------

const TITLE_BAR: Line[] = [
  {
    ...{ name: "Go to another project", section: "5.8", where: "both", start: "ask" },
    way: [tabTo(PROJECT), "Enter", down(choice(/^shop-web/)), "Enter"],
    end: [{ act: "settings", with: { change: { project: "w-shop-web" } } }, { on: PROJECT }],
    also: [choice(/./, { in: menu(/^Project: /) })],
  },
  {
    ...{ name: "Take a project off the list", section: "5.8", where: "both", start: "ask" },
    open: { answers: { "call.forget": done() } },
    way: [
      tabTo(PROJECT),
      "Enter",
      down(menuitem("Remove from this list")),
      "ArrowRight",
      down(menuitem(/^notes-api/)),
      "Enter",
    ],
    end: [{ call: "call.forget", with: { project: "w-notes-api" } }, { on: PROJECT }],
  },
  {
    ...{ name: "Open a folder", section: "12.10", where: "pro", start: "ask" },
    way: ["Control+o"],
    end: [{ act: "folder" }],
    also: [menuitem(/^Open a folder…/)],
  },
  {
    ...{ name: "Open a folder from the menu", section: "12.10", where: "pro", start: "ask" },
    way: [tabTo(PROJECT), "Enter", down(menuitem(/^Open a folder…/)), "Enter"],
    end: [{ act: "folder" }],
  },
  {
    ...{ name: "Copy the name of the branch", section: "12.1", where: "pro", start: "ask" },
    way: [tabTo(button(/^Branch: /)), "Enter", down(menuitem("Copy branch name")), "Enter"],
    end: [{ act: "copy", with: { text: "main" } }, { on: button(/^Branch: /) }],
    narrow: { none: "Below 760 pixels the title bar has no branch (12.1)" },
    also: [choice(/^main /)],
  },
  {
    ...{ name: "See the changes of a copy from the title bar", section: "12.1", where: "pro" },
    start: "ask",
    way: [tabTo(button(/^Branch: /)), "Enter", down(menuitem(/^csv-codex/)), "Enter"],
    end: [{ see: tab(/^Changes/, { selected: true }) }, { text: /csv-codex/, in: VIEWS }],
    narrow: { none: "Below 760 pixels the title bar has no branch (12.1)" },
    also: [menuitem(/^(csv-claude|list-by-month)/)],
  },
  {
    ...{ name: "Go to Pro and to Lite with the keys", section: "10.1", where: "both" },
    start: "ask",
    way: ["Control+Shift+m"],
    end: [{ act: "settings" }],
  },
  {
    ...{ name: "Go to Pro", section: "10.1", where: "lite", start: "ask" },
    way: [tabTo(radio("Lite", { in: BAR })), "ArrowRight"],
    end: [{ act: "settings", with: { change: { mode: "pro" } } }, { on: radio("Pro") }],
  },
  {
    ...{ name: "Go to Lite", section: "10.1", where: "pro", start: "ask" },
    way: [tabTo(radio("Pro", { in: BAR })), "ArrowLeft"],
    end: [{ act: "settings", with: { change: { mode: "lite" } } }, { on: radio("Lite") }],
  },
  {
    ...{ name: "Minimize the window", section: "10.2", where: "both", start: "ask" },
    way: press(button("Minimize")),
    end: [{ act: "minimize" }],
  },
  {
    ...{ name: "Fill the screen with the window", section: "10.2", where: "both", start: "ask" },
    way: press(button("Maximize")),
    end: [{ act: "maximize" }],
  },
  {
    ...{ name: "Give the window its size back", section: "10.2", where: "both", start: "ask" },
    happens: (view) => view.send({ type: "window", maximized: true, focused: true }),
    way: press(button("Restore")),
    end: [{ act: "maximize" }],
  },
  {
    ...{ name: "Close the window", section: "10.3", where: "both", start: "ask" },
    way: press(button("Close", { in: BAR })),
    end: [{ act: "close" }],
  },
  {
    ...{ name: "Make everything larger", section: "15.4", where: "both", start: "ask" },
    way: ["Control+="],
    end: [{ act: "settings", with: { change: { zoom: 1.1 } } }],
  },
  {
    ...{ name: "Make everything smaller", section: "15.4", where: "both", start: "ask" },
    way: ["Control+-"],
    end: [{ act: "settings", with: { change: { zoom: 0.9 } } }],
  },
  {
    ...{ name: "Give everything its size back", section: "15.4", where: "both", start: "ask" },
    way: ["Control+=", "Control+0"],
    end: [{ act: "settings", with: { change: { zoom: 1 } } }],
  },
];

// ---- the panels ---------------------------------------------------------------------------------

const PANELS: Line[] = [
  ...(
    [
      ["Files", "Control+b", FILES],
      ["Requests and properties", "Control+Alt+b", SIDE],
      ["Timeline", "Control+j", TIMELINE],
    ] as const
  ).flatMap(([name, key, panel]): Line[] => [
    {
      ...{ name: `Fold and open the panel ${name} with its keys`, section: "12.1", where: "pro" },
      start: "ask",
      way: [key, key],
      end: [{ see: panel }, { see: button(name, { in: BAR, pressed: true }) }],
      narrow: { none: NO_SIDE },
    },
    {
      ...{ name: `Fold the panel ${name}`, section: "12.1", where: "pro", start: "ask" },
      way: press(button(name, { in: BAR })),
      end: [{ gone: panel }, { on: button(name, { in: BAR }) }],
      narrow: { none: NO_SIDE },
    },
    {
      ...{ name: `Fold the panel ${name} from inside it`, section: "12.1", where: "pro" },
      start: "ask",
      way: [into(panel), key],
      end: [{ gone: panel }],
      narrow: { none: NO_SIDE },
    },
  ]),
  {
    ...{ name: "Give the file list another width", section: "12.1", where: "pro", start: "ask" },
    way: [into(FILES), tabTo(separator("Width of the file list")), "ArrowRight"],
    end: [{ changed: FILES, what: "width" }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Give the right panel another width", section: "12.1", where: "pro", start: "ask" },
    way: [into(SIDE), tabTo(separator("Width of the right panel")), "ArrowLeft"],
    end: [{ changed: SIDE, what: "width" }],
    narrow: { none: NO_SIDE },
  },
  {
    ...{ name: "Give a panel its first size back", section: "12.1", where: "pro", start: "ask" },
    open: { settings: { panels: { files: 400 } } },
    way: [into(FILES), tabTo(separator("Width of the file list")), "Enter"],
    end: [{ changed: FILES, what: "width" }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Give the timeline another height", section: "12.1", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(separator("Height of the timeline")), "ArrowUp"],
    end: [{ changed: TIMELINE, what: "height" }],
    // A low window gives it less than it wants, so there it cannot be made higher. In one of 450
    // pixels it has only its head, and the height it is given counts when the window is higher again.
    narrow: {
      way: [into(TIMELINE), tabTo(separator("Height of the timeline")), "ArrowDown"],
      end: [{ changed: separator("Height of the timeline"), what: "value" }],
    },
  },
  {
    ...{ name: "Go to the tab Changes", section: "12", where: "pro", start: "ask" },
    way: CHANGES_TAB,
    end: [{ see: tab(/^Changes/, { selected: true }) }, { on: tab(/^Changes/) }],
  },
  {
    ...{ name: "Go to the changes with their key", section: "15.4", where: "pro", start: "ask" },
    way: ["Control+2"],
    end: [{ see: tab(/^Changes/, { selected: true }) }],
  },
  {
    ...{ name: "Go to the decisions with their key", section: "15.4", where: "pro", start: "ask" },
    way: ["Control+3"],
    end: [{ see: tab(/^Decisions/, { selected: true }) }],
  },
  {
    ...{ name: "Go back to the map with its key", section: "15.4", where: "pro", start: "ask" },
    way: [...CHANGES_TAB, "Control+1"],
    end: [{ see: tab("Map", { selected: true }) }],
  },
  {
    ...{ name: "Go to the tab Map", section: "12", where: "pro", start: "ask" },
    way: [...CHANGES_TAB, ...MAP_TAB],
    end: [{ see: tab("Map", { selected: true }) }, { see: MAP }],
  },
  {
    ...{ name: "Go to the tab Decisions", section: "12", where: "pro", start: "ask" },
    way: DECISIONS_TAB,
    end: [{ see: tab(/^Decisions/, { selected: true }) }, { see: table("Decisions") }],
  },
  {
    ...{ name: "Go to the properties and back to the requests", section: "12.4", where: "pro" },
    start: "ask",
    way: [into(SIDE), tabTo(tab(ASKS, { in: SIDE })), "ArrowRight", "ArrowLeft"],
    end: [{ see: tab(ASKS, { selected: true }) }, { on: tab(ASKS) }],
    also: [tab("Properties"), tab(ASKS)],
    narrow: { way: [into(VIEWS), tabTo(tab(ASKS)), "ArrowRight", "ArrowLeft"] },
  },
];

// ---- the plan -----------------------------------------------------------------------------------

const WAITING = button(/^Months in local time/);
const BLOCK = button(/, (done|to do|in progress|waits for you|Stopped|dropped)\b/, { in: PLAN });
const WORKING = button(/^Shorten the examples/);
const THE_MAP: Line[] = [
  {
    ...{ name: "Open a step of the plan", section: "11.5", where: "lite", start: "run" },
    way: [into(PLAN), "Home", right(button(/^Warn over the limit/)), "Enter"],
    end: [
      { see: button(/^Warn over the limit/, { expanded: true }) },
      { see: button("See the code in Pro") },
    ],
    narrow: { none: NO_MAP },
    also: [BLOCK],
  },
  {
    ...{ name: "Close a step again", section: "11.5", where: "lite", start: "run" },
    way: [into(PLAN), "Home", right(button(/^Warn over the limit/)), "Enter", "Escape"],
    end: [
      { see: button(/^Warn over the limit/, { expanded: false }) },
      { on: button(/^Warn over the limit/) },
    ],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "See the code of a step in Pro", section: "11.5", where: "lite", start: "run" },
    way: [
      into(PLAN),
      "Home",
      right(button(/^Warn over the limit/)),
      "Enter",
      ...press(button("See the code in Pro")),
    ],
    end: [{ act: "settings", with: { change: { mode: "pro" } } }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Follow the lines from step to step", section: "11.6", where: "lite" },
    start: "ask",
    way: [into(PLAN), "Home", "ArrowRight"],
    end: [{ on: button(/^Warn over the limit/) }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Move the map", section: "11.6", where: "lite", start: "ask" },
    way: [into(PLAN), "Shift+ArrowRight"],
    end: [{ changed: WORKING, what: "place" }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Come nearer to the map", section: "11.6", where: "lite", start: "ask" },
    way: [into(PLAN), "+"],
    end: [{ changed: WORKING, what: "width" }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Go away from the map", section: "11.6", where: "lite", start: "ask" },
    way: [into(PLAN), "-"],
    end: [{ changed: WORKING, what: "width" }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "See the whole map", section: "11.4", where: "lite", start: "ask" },
    way: [into(PLAN), "+", "+", "0"],
    end: [{ see: heading(/^Report speed/) }, { see: WAITING }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "See the whole map with its button", section: "11.4", where: "lite", start: "ask" },
    way: [into(PLAN), "+", ...press(button("Show the whole map"))],
    end: [{ see: WAITING }, { on: button("Show the whole map") }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Go from a feature to its steps", section: "11.4", where: "lite", start: "far" },
    way: [into(PLAN), "Home", down(button(/^Sign-up/)), right(button(/^Sign-in/)), "Enter"],
    end: [{ moved: ".lite-world" }, { on: button(/^Sign-in/) }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Read what is done at a step when it is cut", section: "11.2", where: "lite" },
    start: "long",
    open: openOf("lite-long"),
    way: [into(PLAN), "Home", right(button(/^Recurring expenses/))],
    end: [{ tip: /^Building the warning that appears after every expense in a m/ }],
    narrow: { none: NO_MAP },
  },
  {
    ...{ name: "Copy the command that calls LEMON", section: "11.9", where: "lite" },
    start: "start",
    way: press(button("Copy /lemon app")),
    end: [{ act: "copy", with: { text: "/lemon app" } }, { on: button(/^Cop(y|ied)/) }],
    also: [button(/^Copy .lemon app$/)],
  },
  {
    ...{ name: "Copy the command that calls LEMON in Pro", section: "11.9", where: "pro" },
    start: "first",
    way: press(button("Copy /lemon app")),
    end: [{ act: "copy", with: { text: "/lemon app" } }, { on: button(/^Cop(y|ied)/) }],
    also: [button(/^Copy .lemon app$/)],
    narrow: { way: [tabTo(SHOWN), "Home", right(tab("Map")), ...press(button("Copy /lemon app"))] },
  },
  {
    ...{ name: "Connect an agent from the empty screen", section: "11.9", where: "lite" },
    start: "start",
    open: { change: withoutAgents },
    way: press(button("Connect an agent")),
    end: [{ see: SETTINGS_DIALOG }, { see: region("Agents", { in: SETTINGS_DIALOG }) }],
  },
];

/** No agent is connected: the card asks for one. */
function withoutAgents({ agents }: Sample): void {
  for (const agent of agents) agent.connected = "no";
}

// ---- the requests -------------------------------------------------------------------------------

const ALLOWED: Record<string, Canned> = { "approval.decide": done() };
const FIRST = article(/^Install date-fns/);
const OTHER = button(/^What day is/, { in: list("Other requests") });
const QUESTION = article(/^Where is the limit kept/);
const WORDS = textbox("Or answer in your own words");
const CONFLICT = article(/^What day is/);

/** The first request came through the hook of Codex, which can also ask by itself (7.6). */
const ofCodex: Change = ({ state }) => {
  const [first] = state.requests;
  if (first) Object.assign(first, { agent: "codex", can: ["allow", "always", "deny", "terminal"] });
};
/** Its command changes more lines than are drawn at once (7.13). */
const withLongDiff: Change = ({ state }) => {
  const [first] = state.requests;
  if (first?.detail.kind !== "tool") return;
  const lines = Array.from({ length: 260 }, (_, i) => `+line ${i}`);
  first.detail.diff = `@@ -0,0 +1,260 @@\n${lines.join("\n")}\n`;
};
/** A plan that is longer than its card (11.7). */
const longText: Change = (sample) => {
  REQUESTS.text?.("pro")(sample);
  const [first] = sample.state.requests;
  if (first?.detail.kind !== "plan") return;
  const { text } = first.detail;
  first.detail.text = Array.from({ length: 12 }, () => text).join("\n\n");
};
const SECRET: Change = (sample) => {
  REQUESTS.question?.("lite")(sample);
  const [first] = sample.state.requests;
  if (first?.detail.kind !== "question") return;
  first.detail.questions = [
    { text: "Which key opens the store?", header: null, several: false, options: [], secret: true },
  ];
};

/** The two versions come beside the card, and below 760 pixels in its place (12.1, 12.10). */
const openConflict: Step[] = [
  ...press(OTHER),
  { wide: [], narrow: [into(VIEWS), tabTo(SHOWN), "Home"] },
];
const THE_REQUESTS: Line[] = [
  {
    ...{ name: "Allow once", section: "7.2", where: "both", start: "ask" },
    open: { answers: ALLOWED },
    way: press(button(/^Allow once/)),
    end: [{ call: "approval.decide", with: { decision: "allow" } }],
    also: [button(/^Allow once/)],
  },
  {
    ...{ name: "Allow once with the keys", section: "7.2", where: "both", start: "ask" },
    open: { answers: ALLOWED },
    way: ["Alt+a"],
    end: [{ call: "approval.decide", with: { decision: "allow" } }],
  },
  {
    ...{ name: "Allow always", section: "7.9", where: "both", start: "ask" },
    open: { answers: ALLOWED },
    way: [tabTo(button("Always")), "Enter", down(menuitem("npm install …")), "Enter"],
    end: [{ call: "approval.decide", with: { decision: "allowAlways" } }],
    also: [menuitem(/./, { in: menu("Always") })],
  },
  {
    ...{ name: "Allow once and not be asked for edits", section: "7.3", where: "both" },
    start: "ask",
    open: { change: WITH_MODES.ask, answers: ALLOWED },
    way: press(button("Allow, and do not ask for edits")),
    end: [{ call: "approval.decide", with: { decision: "allow", mode: "acceptEdits" } }],
  },
  {
    ...{ name: "Deny without a reason", section: "7.3", where: "both", start: "ask" },
    open: { answers: ALLOWED },
    way: ["Alt+d", "Enter"],
    end: [{ call: "approval.decide", with: { decision: "deny" } }],
  },
  {
    ...{ name: "Deny with a reason", section: "7.3", where: "both", start: "ask" },
    open: { answers: ALLOWED },
    way: [
      ...press(button(/^Deny/)),
      { type: "Use what Node has" },
      ...press(button("Deny", { in: article(/./) })),
    ],
    end: [{ call: "approval.decide", with: { decision: "deny" } }],
    also: [textbox("What should it do instead?")],
  },
  {
    ...{ name: "Take a denial back", section: "7.3", where: "both", start: "ask" },
    way: ["Alt+d", "Escape"],
    end: [{ see: button(/^Allow once/) }, { on: button(/^Deny/) }],
  },
  {
    ...{ name: "Take a denial back with its button", section: "7.3", where: "both", start: "ask" },
    way: ["Alt+d", ...press(button("Back"))],
    end: [{ see: button(/^Allow once/) }, { on: button(/^Deny/) }],
  },
  {
    ...{ name: "Copy the command of a request", section: "7.13", where: "both", start: "ask" },
    way: press(button("Copy", { in: FIRST })),
    end: [{ act: "copy", with: { text: "npm install date-fns@4" } }],
  },
  {
    ...{ name: "Open another request", section: "7.12", where: "lite", start: "ask" },
    way: press(OTHER),
    end: [{ see: CONFLICT }, { on: CONFLICT }],
    also: [button(/./, { in: list("Other requests") })],
  },
  {
    ...{ name: "Open another request in Pro", section: "7.12", where: "pro", start: "ask" },
    way: openConflict,
    end: [{ see: CONFLICT }],
  },
  {
    ...{ name: "Let the agent ask by itself", section: "7.6", where: "both", start: "ask" },
    open: { change: ofCodex, answers: ALLOWED },
    way: press(button("Answer in Codex")),
    end: [{ call: "approval.decide", with: { decision: "terminal" } }],
  },
  {
    ...{ name: "Let Cursor go on with a command", section: "7.7", where: "both", start: "cursor" },
    open: { change: REQUESTS.cursor?.("lite"), answers: ALLOWED },
    way: press(button("Go on in Cursor")),
    end: [{ call: "approval.decide", with: { decision: "terminal" } }],
  },
  {
    ...{ name: "See the rest of a long change", section: "7.13", where: "pro", start: "ask" },
    open: { change: withLongDiff },
    way: press(button(/more lines$/, { in: FIRST })),
    end: [{ text: /line 259/, in: FIRST }],
  },
  {
    ...{ name: "Read a long request to its end", section: "7.2", where: "pro", start: "ask" },
    open: { change: withLongDiff },
    way: [tabTo(group(/^Install date-fns/, { in: FIRST })), "End"],
    end: [{ changed: group(/^Install date-fns/, { in: FIRST }), what: "scroll" }],
  },
  {
    ...{ name: "Scroll the changed lines of a request", section: "7.13", where: "pro" },
    start: "ask",
    open: { change: withLongDiff },
    way: [tabTo(group("package.json")), "End"],
    end: [{ changed: group("package.json"), what: "scroll" }],
  },
  {
    ...{
      name: "Answer a question with a choice",
      section: "7.4",
      where: "both",
      start: "question",
    },
    open: { change: REQUESTS.question?.("lite") },
    way: [tabTo(radio(/^With the expenses/)), "ArrowDown", ...press(button("Next"))],
    end: [{ see: article(/^What does it count/) }],
    also: [radio(/./, { in: QUESTION })],
  },
  {
    ...{ name: "Go back to the question before", section: "7.4", where: "both", start: "question" },
    open: { change: REQUESTS.question?.("lite") },
    way: [...press(button("Next")), ...press(button("Back"))],
    end: [{ see: QUESTION }],
  },
  {
    ...{ name: "Choose several answers and send them", section: "7.4", where: "both" },
    start: "several",
    open: { change: REQUESTS.several?.("lite"), answers: ALLOWED },
    way: [
      tabTo(radio(/^With the expenses/)),
      " ",
      ...press(button("Next")),
      tabTo(radio(/^Every expense/)),
      " ",
      ...press(button("Next")),
      tabTo(checkbox(/^Last month/)),
      " ",
      ...press(button("Send answers")),
    ],
    end: [{ call: "approval.decide", with: { decision: "allow" } }],
    also: [checkbox(/./, { in: article(/^Which months/) })],
  },
  {
    ...{ name: "Answer a question in own words", section: "7.4", where: "both", start: "question" },
    open: { change: REQUESTS.question?.("lite") },
    way: [tabTo(WORDS), { type: "In the settings" }, "Enter"],
    end: [{ see: article(/^What does it count/) }],
    also: [WORDS],
  },
  {
    ...{
      name: "Answer a question with a secret",
      section: "7.4",
      where: "both",
      start: "question",
    },
    open: { change: SECRET, answers: ALLOWED },
    way: [tabTo(textbox(/./, { in: article(/^Which key/) })), { type: "open sesame" }, "Enter"],
    end: [{ call: "approval.decide", with: { decision: "allow" } }],
  },
  {
    ...{ name: "Start with a plan", section: "7.5", where: "both", start: "text" },
    open: { change: REQUESTS.text?.("lite"), answers: ALLOWED },
    way: press(button(/^Start/)),
    end: [{ call: "approval.decide", with: { decision: "allow" } }],
  },
  {
    ...{ name: "Start with a plan and not be asked for edits", section: "7.5", where: "both" },
    start: "text",
    open: { change: WITH_MODES.text, answers: ALLOWED },
    way: press(button("Start, and do not ask for edits")),
    end: [{ call: "approval.decide", with: { decision: "allow", mode: "acceptEdits" } }],
  },
  {
    ...{ name: "Ask for changes of a plan", section: "7.5", where: "both", start: "text" },
    open: { change: REQUESTS.text?.("lite"), answers: ALLOWED },
    way: [...press(button(/^Ask for changes/)), { type: "Leave the mails out" }, "Enter"],
    end: [{ call: "approval.decide", with: { decision: "deny" } }],
  },
  {
    ...{ name: "Read a plan that is a text", section: "11.7", where: "pro", start: "text" },
    open: { change: longText },
    way: [tabTo(group("Plan")), "End"],
    end: [{ changed: group("Plan"), what: "scroll" }],
  },
  {
    ...{ name: "Choose one of two versions", section: "7.14", where: "lite", start: "ask" },
    open: { answers: { "coderun.resolve": done() } },
    way: [...press(OTHER), ...press(button("Choose 3 April"))],
    end: [{ call: "coderun.resolve" }],
    also: [button(/^Choose /)],
  },
  {
    ...{ name: "Choose one of two versions in Pro", section: "7.14", where: "pro", start: "ask" },
    open: { answers: { "coderun.resolve": done() } },
    way: [...openConflict, ...press(button("Choose 3 April"))],
    end: [{ call: "coderun.resolve" }],
  },
  {
    ...{ name: "Say in own words which version", section: "7.14", where: "lite", start: "ask" },
    open: { answers: { "coderun.resolve": done() } },
    way: [
      ...press(OTHER),
      tabTo(WORDS),
      { type: "The day comes first" },
      ...press(button("Send", { in: CONFLICT })),
    ],
    end: [{ call: "coderun.resolve" }],
  },
  {
    ...{ name: "Have two versions combined", section: "7.14", where: "pro", start: "ask" },
    open: { answers: { "coderun.resolve": done() } },
    way: [...openConflict, ...press(button("Have them combined"))],
    end: [{ call: "coderun.resolve" }],
  },
  {
    ...{ name: "Apply a result from its card", section: "11.7", where: "lite", start: "apply" },
    open: { answers: { "coderun.approve": done() } },
    way: press(button("Apply 3 files")),
    end: [{ call: "coderun.approve" }],
  },
  {
    ...{ name: "Put a result off", section: "11.7", where: "lite", start: "apply" },
    way: press(button("Later")),
    end: [{ see: button(/^Apply to main/, { in: list("Other requests") }) }],
  },
  {
    ...{ name: "Look at a result before it is applied", section: "12.4", where: "pro" },
    start: "apply",
    way: press(button("Check and apply")),
    end: [{ see: dialog("Apply to main") }],
  },
  {
    ...{ name: "See what was finished today", section: "12.4", where: "pro", start: "ask" },
    way: press(button(/^Finished today/)),
    end: [{ see: button(/^Finished today/, { expanded: true }) }, { on: button(/^Finished/) }],
  },
  {
    ...{ name: "Go to a task that was finished today", section: "12.4", where: "pro" },
    start: "calm",
    way: press(button(/^Codex Claude Code CSV import dates/)),
    end: [{ see: heading(/^CSV import dates/) }],
    also: [button(/./, { in: list("Finished today") })],
  },
];

// ---- the file tree ------------------------------------------------------------------------------

const THE_TREE: Line[] = [
  {
    ...{ name: "Select a file", section: "12.2", where: "pro", start: "ask" },
    way: [...toStore, " "],
    end: [{ see: treeitem(/^store\.mjs/, { in: TREE, selected: true }) }, { on: STORE }],
    narrow: { none: NO_TREE },
    also: [treeitem(/./, { in: TREE })],
  },
  {
    ...{ name: "Find a file by its first letters", section: "12.2", where: "pro", start: "ask" },
    way: [...toTree, "Home", { type: "imp" }],
    end: [{ on: treeitem("import.mjs", { in: TREE }) }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Open a file in the editor", section: "12.2", where: "pro", start: "ask" },
    way: [...toStore, "Enter"],
    end: [{ act: "edit", with: { path: "src/io/store.mjs" } }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Open and close a folder", section: "12.2", where: "pro", start: "ask" },
    way: [...toTree, "Home", "ArrowRight"],
    end: [{ see: treeitem("bench", { in: TREE, expanded: true }) }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "See only the changed files", section: "12.2", where: "pro", start: "ask" },
    way: [
      into(FILES),
      tabTo(button("Filter the files")),
      "Enter",
      down(choice("Changed files")),
      "Enter",
    ],
    end: [{ gone: treeitem("import.mjs", { in: TREE }) }, { on: button(/^Filter the files/) }],
    narrow: { none: NO_TREE },
    also: [choice(/^(All files|Files with an agent)$/)],
  },
  {
    ...{ name: "Open and close all folders", section: "12.2", where: "pro", start: "ask" },
    way: [
      into(FILES),
      tabTo(button("More for the files")),
      "Enter",
      down(menuitem("Close all folders")),
      "Enter",
    ],
    end: [
      { see: treeitem("src", { in: TREE, expanded: false }) },
      { on: button("More for the files") },
    ],
    narrow: { none: NO_TREE },
    also: [menuitem("Open all folders")],
  },
  {
    ...{ name: "See the changes of a copy", section: "12.2", where: "pro", start: "ask" },
    way: [into(FILES), ...press(button(/^csv-codex/, { in: list("Copies") }))],
    end: [{ see: tab(/^Changes/, { selected: true }) }],
    narrow: { none: NO_TREE },
    also: [button(/./, { in: list("Copies") })],
  },
];

const THE_FILE: Line[] = [
  {
    ...{ name: "Give an agent a task on a file", section: "12.2", where: "pro", start: "ask" },
    way: [
      ...inFileMenu("Give a task"),
      "ArrowRight",
      down(menuitem("Codex", { in: GIVE })),
      "Enter",
    ],
    end: [{ see: dialog("New task") }],
    narrow: { none: NO_TREE },
    also: [menuitem(/^(Claude Code|Codex|Both, a copy each)$/, { in: GIVE })],
  },
  {
    ...{ name: "Show what a file reaches", section: "12.3", where: "pro", start: "ask" },
    way: [...inFileMenu("Show reach"), "Enter"],
    end: [{ see: button("Reach", { pressed: true }) }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "See the history of a file", section: "12.7", where: "pro", start: "ask" },
    way: [...inFileMenu("Change history"), "Enter"],
    end: [{ see: button("Back to the changes of the day") }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Run the checks of a file", section: "12.2", where: "pro", start: "ask" },
    open: { answers: { "check.run": done() } },
    way: [...inFileMenu(/checks$/), "Enter"],
    end: [{ call: "check.run" }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Open a file in the editor from its menu", section: "12.2", where: "pro" },
    start: "ask",
    way: [...inFileMenu(/^Open in editor/), "Enter"],
    end: [{ act: "edit", with: { path: "src/io/store.mjs" } }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Copy the path of a file", section: "12.2", where: "pro", start: "ask" },
    way: [...inFileMenu("Copy path"), "Enter"],
    end: [{ act: "copy", with: { text: "src/io/store.mjs" } }],
    narrow: { none: NO_TREE },
  },
];

// ---- the map of the code ------------------------------------------------------------------------

const TOOLS = toolbar("Map tools");
/**
 * From the file it stands at: along the line to one that uses it. A small map begins as names, where
 * the folders stand below each other.
 */
const toOther: Step = {
  wide: [{ to: treeitem(/^add\.mjs/, { in: MAP }), by: "ArrowLeft" }],
  narrow: [down(treeitem(/^dates\.mjs/, { in: MAP }))],
};
const OTHER_FILE = /^(src\/commands\/add|src\/core\/dates)\.mjs$/;
const ZOOM = button(/%, go to 100%$/);
const CODE_MAP: Line[] = [
  {
    ...{ name: "Go from file to file on the map", section: "12.3", where: "pro", start: "ask" },
    way: [...onMap, "Home", "ArrowDown"],
    end: [{ on: treeitem(/./, { in: MAP }) }],
    narrow: { way: [...toMap, "Home", "ArrowDown"] },
    also: [treeitem(/./, { in: MAP })],
  },
  {
    ...{ name: "Select a file on the map", section: "12.3", where: "pro", start: "ask" },
    way: [...onMap, toOther, "Enter"],
    end: [{ see: treeitem(/^(add|dates)\.mjs/, { in: MAP, selected: true }) }],
    narrow: { way: [...toMap, toOther, "Enter"] },
  },
  {
    ...{ name: "Open the menu of a file on the map", section: "12.3", where: "pro", start: "ask" },
    way: [...onMap, toOther, "Shift+F10"],
    end: [{ see: menu(OTHER_FILE) }],
    narrow: { way: [...toMap, toOther, "Shift+F10"] },
  },
  {
    ...{ name: "Select nothing", section: "12.3", where: "pro", start: "ask" },
    way: [...onMap, toOther, "Enter", "Escape"],
    end: [{ gone: treeitem(/./, { in: MAP, selected: true }) }],
    narrow: { way: [...toMap, toOther, "Enter", "Escape"] },
  },
  {
    ...{ name: "Move the map of the code", section: "12.3", where: "pro", start: "ask" },
    way: [...onMap, "+", "Shift+ArrowRight"],
    end: [{ moved: ".map-world" }],
    narrow: { way: [...toMap, "+", "Shift+ArrowRight"] },
  },
  ...(["Names", "Code"] as const).map((name): Line => ({
    ...{ name: `See the map as ${name}`, section: "12.3", where: "pro", start: "ask" },
    // Which one is chosen at first goes by the size of the map.
    way: [
      ...MAP_TAB,
      into(VIEWS),
      tabTo(radio(/./, { in: TOOLS, checked: true })),
      { to: radio(name, { in: TOOLS }), by: "ArrowRight" },
    ],
    end: [{ see: radio(name, { checked: true }) }, { on: radio(name) }],
    also: [radio("Files", { in: TOOLS })],
  })),
  ...(["Activity", "Changes", "Reach", "Checks"] as const).map((name): Line => ({
    ...{ name: `Show or hide on the map: ${name}`, section: "12.3", where: "pro", start: "ask" },
    way: [...MAP_TAB, into(VIEWS), ...press(button(name, { in: TOOLS }))],
    end: [
      { see: button(name, { in: TOOLS, pressed: name === "Reach" || name === "Checks" }) },
      { on: button(name, { in: TOOLS }) },
    ],
  })),
  {
    ...{ name: "Zoom the map of the code with its buttons", section: "12.3", where: "pro" },
    start: "ask",
    way: [...MAP_TAB, into(VIEWS), ...press(button("Zoom in", { in: TOOLS }))],
    end: [{ changed: ZOOM, what: "name" }, { on: button("Zoom in", { in: TOOLS }) }],
    also: [button("Zoom out", { in: TOOLS })],
  },
  {
    ...{ name: "Zoom the map of the code with the keys", section: "12.3", where: "pro" },
    start: "ask",
    way: [...toMap, "+"],
    end: [{ changed: ZOOM, what: "name" }],
  },
  {
    ...{ name: "Give the map its own size", section: "12.3", where: "pro", start: "ask" },
    way: [
      ...MAP_TAB,
      into(VIEWS),
      ...press(button("Zoom out", { in: TOOLS })),
      ...press(button(/%, go to 100%$/)),
    ],
    end: [{ see: button("100%, go to 100%") }],
  },
  {
    ...{ name: "See all of the map of the code", section: "12.3", where: "pro", start: "ask" },
    way: [...toMap, "+", "+", ...press(button("Show everything"))],
    end: [{ see: treeitem(/^budget\.mjs/, { in: MAP }) }],
  },
  {
    ...{ name: "See all of the map of the code with 0", section: "12.3", where: "pro" },
    start: "ask",
    way: [...toMap, "+", "+", "0"],
    end: [{ see: treeitem(/^budget\.mjs/, { in: MAP }) }],
  },
];

// ---- the properties -----------------------------------------------------------------------------

/** The finder leads to any file, also to one that no line of the map leads to. */
const findFile = (words: string, name: RegExp): Step[] => [
  ...find(words, option(name)),
  toProperties,
];
const PROPERTIES: Line[] = [
  {
    ...{ name: "See who uses a file", section: "12.4", where: "pro", start: "ask" },
    way: [
      { wide: onMap, narrow: toMap },
      toOther,
      "Enter",
      toProperties,
      ...press(button(/^Directly/)),
    ],
    end: [{ see: button("Reach", { in: TOOLS, pressed: true }) }],
    also: [button(/^Indirectly/), button(/./, { in: list("Used by") })],
  },
  {
    ...{ name: "Go from a file to its check", section: "12.4", where: "pro", start: "checks" },
    way: [...findFile("totals", /^totals\.mjs/), ...press(button(/totals\.test\.mjs/))],
    end: [{ see: heading("totals.test.mjs") }],
    also: [button(/./, { in: list("Checks") })],
  },
  {
    ...{ name: "Run the checks from the properties", section: "14.8", where: "pro" },
    start: "checks",
    open: { answers: { "check.run": done() } },
    way: [...findFile("totals", /^totals\.mjs/), ...press(button("Run its checks"))],
    end: [{ call: "check.run" }],
  },
  {
    ...{ name: "Open the selected file in the editor", section: "12.4", where: "pro" },
    start: "reach",
    way: [
      ...findFile("add.mjs", /^add\.mjs/),
      ...press(button("Open in editor", { in: PROPERTIES_IN })),
    ],
    end: [{ act: "edit", with: { path: "src/commands/add.mjs" } }],
    also: [button(/./, { in: list(/^(Changed by|Decided|Changed after the last checks)$/) })],
  },
];

// ---- the timeline -------------------------------------------------------------------------------

const TRACK = row(/./, { in: TIMELINE });
const HEAD = slider("Time that is shown");
const CLOCK = /^\d\d:\d\d/;
const THE_TIMELINE: Line[] = [
  {
    ...{ name: "Go to the event before and after", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), ...press(button("Previous event")), ...press(button("Next event"))],
    end: [{ on: button("Next event") }, { see: button("Pause") }],
  },
  {
    ...{ name: "Hold the time and play on from there", section: "12.5", where: "pro" },
    start: "ask",
    way: [into(TIMELINE), ...press(button("Pause"))],
    end: [{ see: button("Play from here", { in: TIMELINE }) }],
    also: [button("Play from here", { in: TIMELINE })],
  },
  {
    ...{ name: "Go back to now", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), ...press(button("Pause")), ...press(button("Live"))],
    end: [{ see: button("Pause") }, { on: button("Live") }],
  },
  {
    ...{ name: "Move the line of time", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(HEAD), "Shift+ArrowLeft", "Shift+ArrowLeft"],
    end: [{ changed: HEAD, what: "value" }, { on: HEAD }],
  },
  {
    ...{ name: "Go to the first event and to now", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(HEAD), "Home", "End"],
    end: [{ see: button("Pause") }, { on: HEAD }],
  },
  {
    ...{ name: "Hold and play with the space bar", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(HEAD), " "],
    end: [{ see: button("Play from here", { in: TIMELINE }) }, { on: HEAD }],
  },
  {
    ...{ name: "See less time with the button", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), ...press(button("Zoom in", { in: TIMELINE }))],
    end: [{ changed: slider("Time on screen"), what: "value" }],
    narrow: { none: NO_ZOOM },
    also: [button("Zoom out", { in: TIMELINE })],
  },
  {
    ...{ name: "See more time with the slider", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(slider("Time on screen")), "ArrowLeft"],
    end: [{ changed: slider("Time on screen"), what: "value" }],
    narrow: { none: NO_ZOOM },
  },
  {
    ...{ name: "See more time with the keys", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(HEAD), "-"],
    end: [{ on: HEAD }],
  },
  {
    ...{ name: "Go from task to task", section: "12.5", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(TRACK), "ArrowDown", "Enter"],
    end: [{ see: row(/^CSV import dates/, { selected: true }) }, { on: row(/^CSV import/) }],
    also: [TRACK],
  },
  {
    ...{ name: "See the events as a list", section: "14.6", where: "pro", start: "ask" },
    way: [into(TIMELINE), tabTo(tab("Timeline", { in: TIMELINE })), "ArrowRight"],
    end: [{ see: EVENTS }, { on: tab("Events") }],
    also: [tab("Timeline"), tab("Events")],
  },
  {
    ...{ name: "Go to an event of the list", section: "14.6", where: "pro", start: "ask" },
    way: [
      into(TIMELINE),
      tabTo(tab("Timeline", { in: TIMELINE })),
      "ArrowRight",
      tabTo(EVENTS),
      "ArrowDown",
    ],
    end: [{ text: CLOCK, in: TIMELINE }, { see: button("Play from here", { in: TIMELINE }) }],
    also: [option(/./, { in: EVENTS })],
  },
  {
    ...{ name: "See the events of one agent", section: "14.6", where: "pro", start: "ask" },
    way: [
      into(TIMELINE),
      tabTo(tab("Timeline", { in: TIMELINE })),
      "ArrowRight",
      tabTo(button(/^Agent: /)),
      "Enter",
      down(choice("Cursor")),
      "Enter",
    ],
    end: [{ see: button("Agent: Cursor") }, { on: button("Agent: Cursor") }],
    also: [choice(/./, { in: menu(/^Agent/) })],
    narrow: {
      way: [
        into(TIMELINE),
        tabTo(tab("Timeline", { in: TIMELINE })),
        "ArrowRight",
        tabTo(button(/^Filter/, { in: TIMELINE })),
        "Enter",
        down(choice("Cursor")),
        "Enter",
      ],
      end: [{ gone: option(/Codex/, { in: EVENTS }) }],
    },
  },
  {
    ...{ name: "See the events of one kind", section: "14.6", where: "pro", start: "ask" },
    way: [
      into(TIMELINE),
      tabTo(tab("Timeline", { in: TIMELINE })),
      "ArrowRight",
      tabTo(button(/^Kind: /)),
      "Enter",
      down(choice("Checks")),
      "Enter",
    ],
    end: [{ see: button("Kind: Checks") }, { on: button("Kind: Checks") }],
    narrow: { none: "Both filters are one menu there, gone through by the line before (12.1)" },
  },
];

// ---- the finder ---------------------------------------------------------------------------------

const FOUND = listbox("Found");
const THE_FINDER: Line[] = [
  {
    ...{ name: "Find a file", section: "12.6", where: "pro", start: "ask" },
    way: find("store", option(/^store\.mjs/)),
    end: [{ gone: FINDER }, { see: tab("Properties", { selected: true }) }],
    also: [option(/./, { in: FOUND }), FINDER],
  },
  {
    ...{ name: "Find a function", section: "12.6", where: "pro", start: "ask" },
    way: find("readMonth", option(/^readMonth/)),
    end: [{ gone: FINDER }, { see: tab("Properties", { selected: true }) }],
  },
  {
    ...{ name: "Find a task", section: "12.6", where: "pro", start: "ask" },
    way: find("README examples", option(/Shorter README examples/)),
    end: [{ gone: FINDER }, { see: tab("Properties", { selected: true }) }],
  },
  {
    ...{ name: "Do what a menu has from the finder", section: "12.6", where: "pro", start: "ask" },
    way: find("settings", option(/^Settings/)),
    end: [{ gone: FINDER }, { see: SETTINGS_DIALOG }],
  },
  {
    ...{ name: "Open the finder from the title bar and leave it", section: "12.6", where: "pro" },
    start: "ask",
    way: [
      tabTo(button(/^Find files, tasks, commands/, { in: BAR })),
      "Enter",
      { see: FINDER },
      "Escape",
    ],
    end: [{ gone: FINDER }, { on: button(/^Find files, tasks, commands/, { in: BAR }) }],
  },
];

// ---- the changes --------------------------------------------------------------------------------

const SETS = list("Changes today");
const LINES = toolbar("Changed lines");
const BUDGET = button(/^Claude Code Add monthly budget limits/, { in: SETS });
const numbered = Array.from({ length: 200 }, (_, i) => `const n${i + 1} = ${i + 1};`);
const oneFile = {
  ...{ path: "src/long.mjs", tree: "", status: "modified", added: 1, removed: 1 },
  ...{ base: 1, head: 2, edits: [], revertable: true },
  verification: { then: "none", now: "none", text: coded("") },
  confidence: { level: "exact", percent: null, reason: coded("") },
};
/** A set of one long file with a change in the middle: the lines around it are left out (12.7). */
const withFolds: Record<string, Canned> = {
  "changes.list": done({
    files: [oneFile],
    groups: [],
    totals: { files: 1, added: 0, removed: 0 },
  }),
  "changes.file": done({
    ...oneFile,
    baseText: numbered.join("\n"),
    headText: numbered.with(99, "hundred();").join("\n"),
  }),
};
/** Without the list at the left the bar has a menu of the sets (12.7). */
const toBudget: Step[] = [
  ...CHANGES_TAB,
  {
    wide: [into(FILES), tabTo(button(/./, { in: SETS })), down(BUDGET), "Enter"],
    narrow: [
      into(VIEWS),
      tabTo(button(/./, { in: LINES })),
      "Enter",
      down(choice(/^Add monthly budget limits/)),
      "Enter",
    ],
  },
];
const CODE = list(/^Add monthly budget limits/);
const UNDO = dialog("Undo preview");
const undone = done({ revert: "r", files: ["a", "b"], session: 1, episode: 1 });

/** An undo that a later change is in the way of, with the ways on (12.8). */
const inTheWay = done({
  ...{ id: "p1", digest: "d1", target: null, title: coded("Undo"), ok: false, pause: null },
  ...{ refusal: coded("Codex changed the same lines later."), also: [] },
  files: [
    {
      ...{ path: "a.mjs", tree: "", action: "refused", why: coded("Codex, 14:31") },
      ...{ current: { sha256: "1", text: "new" }, result: { text: "old" } },
      conflict: {
        reason: coded("Codex changed these lines at 14:31."),
        left: { label: coded("What the change left"), lines: ["one", "two"], start: 3 },
        right: { label: coded("Now"), lines: ["1"], start: 3, actor: "codex" },
      },
    },
  ],
  ways: [{ target: null, label: coded("Preview again"), effect: coded("Reads the files.") }],
});
/** An undo after which two assumptions no longer hold. */
const retiring = done({
  ...{ id: "p1", digest: "d1", target: null, title: coded("Undo"), ok: true, refusal: null },
  ...{ pause: null, ways: [] },
  files: [
    {
      ...{ path: "a.mjs", tree: "", action: "restore", why: coded(""), conflict: null },
      ...{ current: { sha256: "1", text: "new" }, result: { text: "old" } },
    },
  ],
  also: [{ kind: "retire", decision: 3, text: coded("Retires: skips rows"), checked: true }],
});

const THE_CHANGES: Line[] = [
  {
    ...{ name: "Choose a set of changes", section: "12.7", where: "pro", start: "ask" },
    way: toBudget,
    end: [{ see: CODE }, { on: BUDGET }],
    narrow: { end: [{ see: CODE }] },
    also: [button(/./, { in: SETS }), button(/./, { in: LINES, expanded: false })],
  },
  {
    ...{ name: "Go to a file of a set", section: "12.7", where: "pro", start: "ask" },
    way: [...toBudget, down(button(/^add\.mjs/, { in: SETS })), "Enter"],
    end: [{ on: button(/^add\.mjs/, { in: SETS }) }, { see: heading("src/commands/add.mjs") }],
    narrow: { none: "Below 760 pixels a set has no list of its files; its lines have all (12.7)" },
  },
  {
    ...{ name: "See the changes of one agent", section: "12.7", where: "pro", start: "ask" },
    way: [
      ...CHANGES_TAB,
      into(FILES),
      tabTo(button("Filter the changes")),
      "Enter",
      down(choice("Codex")),
      "Enter",
    ],
    end: [{ gone: BUDGET }, { on: button("Filter: Codex") }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Open all files of a set in the editor", section: "12.7", where: "pro" },
    start: "ask",
    way: [
      ...toBudget,
      tabTo(button("More for the changes")),
      "Enter",
      down(menuitem("Open all in editor")),
      "Enter",
    ],
    end: [{ act: "edit" }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "See the versions side by side", section: "12.7", where: "pro", start: "ask" },
    way: [...CHANGES_TAB, into(VIEWS), tabTo(radio("Unified")), "ArrowRight"],
    end: [{ see: radio("Side by side", { checked: true }) }, { on: radio("Side by side") }],
  },
  {
    ...{ name: "Go from change to change", section: "12.7", where: "pro", start: "ask" },
    way: [...toBudget, ...press(button("Next change"))],
    end: [{ on: button("Next change") }],
  },
  {
    ...{ name: "Go back to the change before", section: "12.7", where: "pro", start: "ask" },
    way: [
      ...toBudget,
      ...press(button("Next change")),
      { to: button("Previous change"), by: "Shift+Tab" },
      "Enter",
    ],
    end: [{ on: button("Previous change") }],
  },
  {
    ...{ name: "Open the line on screen in the editor", section: "12.7", where: "pro" },
    start: "ask",
    way: [...toBudget, { see: CODE }, ...press(button("Open in editor", { in: LINES }))],
    end: [{ act: "edit" }],
  },
  {
    ...{ name: "Scroll the changed lines", section: "12.7", where: "pro", start: "ask" },
    way: [...toBudget, tabTo(CODE), "End"],
    end: [{ changed: CODE, what: "scroll" }],
  },
  {
    ...{ name: "Open the lines that are left out", section: "12.7", where: "pro", start: "ask" },
    open: { answers: withFolds },
    way: [...toBudget, ...press(button(/^Show \d+ unchanged/, { in: CODE }))],
    end: [{ on: CODE }],
  },
  {
    ...{ name: "Copy a line", section: "12.7", where: "pro", start: "ask" },
    // The first line on screen, and with it the one below.
    way: [...toBudget, tabTo(CODE), "Shift+ArrowDown", "Shift+ArrowDown", COPY],
    end: [{ copied: /^[^\n]+\n[^\n]+$/ }],
  },
  {
    ...{ name: "Leave the history of a file", section: "12.7", where: "pro", start: "ask" },
    way: [
      ...inFileMenu("Change history"),
      "Enter",
      ...press(button("Back to the changes of the day")),
    ],
    end: [{ see: SETS }],
    narrow: { none: NO_TREE },
  },
  {
    ...{ name: "Undo one file", section: "12.8", where: "pro", start: "ask" },
    open: { answers: { "revert.apply": undone } },
    way: [
      ...toBudget,
      ...press(button("Undo src/budget.mjs")),
      { see: UNDO },
      ...press(button(/^Undo \d+ file/, { in: UNDO })),
    ],
    end: [{ call: "revert.apply" }],
    also: [button(/^Undo /)],
  },
  {
    ...{ name: "Undo a whole set, or leave it", section: "12.8", where: "pro", start: "ask" },
    way: [...toBudget, toProperties, ...press(button("Undo all…")), { see: UNDO }, "Escape"],
    end: [{ gone: UNDO }, { on: button("Undo all…") }],
  },
  {
    ...{ name: "See each file of an undo", section: "12.8", where: "pro", start: "ask" },
    way: [
      ...toBudget,
      toProperties,
      ...press(button("Undo all…")),
      { see: UNDO },
      ...press(button("src/budget.mjs", { in: UNDO })),
      tabTo(group("src/budget.mjs")),
    ],
    end: [{ on: group("src/budget.mjs") }],
    also: [
      button(/./, { in: table("Files") }),
      group(/\.\w+$/, { in: UNDO }),
      button("Cancel", { in: UNDO }),
    ],
  },
  {
    ...{ name: "Find another way when an undo is refused", section: "12.8", where: "pro" },
    start: "ask",
    open: { answers: { "revert.preview": inTheWay } },
    way: [
      ...toBudget,
      toProperties,
      ...press(button("Undo all…")),
      { see: UNDO },
      ...press(button("Preview again")),
    ],
    end: [{ on: button("Preview again") }],
  },
  {
    ...{ name: "Say which assumptions an undo ends", section: "12.8", where: "pro", start: "ask" },
    open: { answers: { "revert.preview": retiring, "revert.apply": undone } },
    way: [
      ...toBudget,
      toProperties,
      ...press(button("Undo all…")),
      { see: UNDO },
      tabTo(checkbox("Retires: skips rows")),
      " ",
      ...press(button("Undo 1 file", { in: UNDO })),
    ],
    end: [{ call: "revert.apply", with: { retire: [] } }],
  },
  {
    ...{ name: "Go from a set to what was assumed", section: "12.7", where: "pro", start: "ask" },
    way: [
      ...toBudget,
      toProperties,
      ...press(button(/^A budget month starts/, { in: PROPERTIES_IN })),
    ],
    end: [{ see: tab(/^Decisions/, { selected: true }) }],
    also: [button("Open in editor", { in: PROPERTIES_IN }), group("Your instruction")],
  },
  {
    ...{ name: "Apply a result", section: "12.8", where: "pro", start: "apply" },
    open: { answers: { "coderun.approve": done() } },
    way: [
      ...press(button("Check and apply")),
      { see: dialog("Apply to main") },
      ...press(button(/^Apply \d+ files/, { in: dialog("Apply to main") })),
    ],
    end: [{ call: "coderun.approve" }],
    also: [button("Cancel", { in: dialog("Apply to main") }), button("Check again")],
  },
];

// ---- decisions and an earlier time ---------------------------------------------------------------

const DECISIONS = table("Decisions");
const START_DAY = button(/^A budget month starts/, { in: DECISIONS });
const toDecision: Step[] = [...DECISIONS_TAB, into(VIEWS), tabTo(START_DAY), "Enter"];
const decided: Record<string, Canned> = { "journal.decide": done() };
const NEW_WORDS = textbox(/^In your own words|^What it should be|^Your words/);
const SINCE = listbox("Files changed since then");
/** What changed since then stands in the place of the requests. */
const toEarlier: Step[] = [
  into(TIMELINE),
  tabTo(HEAD),
  { times: 20, key: "Shift+ArrowLeft" },
  { wide: [into(SIDE)], narrow: [into(VIEWS), tabTo(SHOWN), "Home"] },
];
const THE_DECISIONS: Line[] = [
  {
    ...{ name: "Choose a decision", section: "12.9", where: "pro", start: "decisions" },
    way: toDecision,
    end: [{ see: button("Right") }],
    narrow: { way: [...toDecision, toProperties] },
    also: [button(/./, { in: DECISIONS })],
  },
  {
    ...{ name: "Go from a decision to a file it is used in", section: "12.9", where: "pro" },
    start: "decisions",
    way: [
      {
        wide: [...DECISIONS_TAB, into(VIEWS), tabTo(START_DAY), "ArrowRight", "Enter"],
        narrow: [
          ...toDecision,
          toProperties,
          ...press(button("src/budget.mjs", { in: PROPERTIES_IN })),
        ],
      },
    ],
    end: [{ see: heading("budget.mjs") }],
  },
  {
    ...{ name: "Confirm an assumption", section: "12.9", where: "pro", start: "decisions" },
    open: { answers: decided },
    way: [...toDecision, toProperties, ...press(button("Right"))],
    end: [{ call: "journal.decide", with: { action: "confirm" } }],
  },
  {
    ...{ name: "Decide otherwise in own words", section: "12.9", where: "pro", start: "decisions" },
    open: { answers: decided },
    way: [
      ...toDecision,
      toProperties,
      ...press(button("Change…")),
      { type: "A budget month starts on the 25th" },
      "Enter",
    ],
    end: [{ call: "journal.decide", with: { action: "replace" } }],
    also: [button("Change"), button("Back"), NEW_WORDS],
  },
  {
    ...{ name: "Leave a decision as it is", section: "12.9", where: "pro", start: "decisions" },
    way: [...toDecision, toProperties, ...press(button("Change…")), "Escape"],
    end: [{ on: button("Change…") }],
  },
  {
    ...{
      name: "Go from a decision to its task",
      section: "12.9",
      where: "pro",
      start: "decisions",
    },
    way: [
      ...toDecision,
      toProperties,
      ...press(button(/Add monthly budget limits$/, { in: PROPERTIES_IN })),
    ],
    end: [{ see: heading("Add monthly budget limits") }],
    also: [button("src/budget.mjs", { in: PROPERTIES_IN })],
  },
  {
    ...{ name: "Take a permission away", section: "12.9", where: "pro", start: "decisions" },
    open: { answers: { "approval.removeRule": done() } },
    way: [
      ...DECISIONS_TAB,
      into(VIEWS),
      tabTo(button(/./, { in: table("Permissions") })),
      down(button("npm test", { in: table("Permissions") })),
      "Enter",
      { see: menu(/./) },
      down(menuitem(/^Remove /)),
      "Enter",
    ],
    end: [{ call: "approval.removeRule" }],
    also: [button(/./, { in: table("Permissions") })],
  },
  {
    ...{ name: "Go from the permissions to their rules", section: "12.9", where: "pro" },
    start: "decisions",
    way: [
      ...DECISIONS_TAB,
      into(VIEWS),
      tabTo(button(/./, { in: table("Permissions") })),
      "Enter",
      { see: menu(/./) },
      down(menuitem("Rules…")),
      "Enter",
    ],
    end: [{ see: region("Rules", { in: SETTINGS_DIALOG }) }],
  },
  {
    ...{ name: "Read an earlier plan", section: "12.9", where: "pro", start: "ask" },
    open: { change: withOlder },
    way: [
      tabTo(PROJECT),
      "Enter",
      down(menuitem("Earlier plans…")),
      "Enter",
      { see: dialog("Earlier plans") },
      "ArrowDown",
      "Enter",
    ],
    end: [{ see: region("Read bank exports by month and shop") }],
    also: [button(/./, { in: list("Earlier plans") })],
  },
  {
    ...{ name: "See an earlier time and go back to now", section: "12.9", where: "pro" },
    start: "ask",
    way: [...toEarlier, ...press(button("Back to now"))],
    end: [{ see: button("Pause", { in: TIMELINE }) }],
  },
  {
    ...{ name: "Play the day from an earlier time", section: "12.9", where: "pro", start: "ask" },
    way: [...toEarlier, ...press(button("Play from here", { in: PROPERTIES_IN }))],
    end: [
      { see: button("Pause", { in: PROPERTIES_IN }) },
      { on: button("Pause", { in: PROPERTIES_IN }) },
    ],
    also: [button(/^(Play from here|Pause)$/)],
  },
  {
    ...{ name: "Go to a file that changed since then", section: "12.9", where: "pro" },
    start: "ask",
    way: [...toEarlier, tabTo(SINCE), "ArrowDown", "Enter"],
    end: [{ see: option(/./, { in: SINCE, selected: true }) }],
    also: [option(/./, { in: SINCE })],
  },
];

// ---- starting work, and work that was started ------------------------------------------------------

const TASK = dialog("New task");
const WHAT = textbox("What should change?");
/** The repository that the folder of the task lacks (docs/inside.md section 7). */
const FIRST_COMMIT = group("Make a repository here", { in: TASK });
const NEW_TASK: Line[] = [
  {
    ...{ name: "Start a task", section: "12.10", where: "pro", start: "ask" },
    open: { answers: { "coderun.start": done({ id: "run-new" }) } },
    way: ["Control+n", { see: TASK }, { type: "Print the list by month" }, "Control+Enter"],
    end: [{ call: "coderun.start" }, { gone: TASK }],
    also: [WHAT, menuitem(/^New task…/)],
  },
  {
    ...{ name: "Start a task with the button", section: "12.10", where: "pro", start: "ask" },
    open: { answers: { "coderun.start": done({ id: "run-new" }) } },
    way: [
      "Control+n",
      { see: TASK },
      { type: "Print the list by month" },
      ...press(button("Start", { in: TASK })),
    ],
    end: [{ call: "coderun.start" }, { gone: TASK }],
  },
  {
    ...{ name: "Choose who does a task", section: "12.10", where: "pro", start: "ask" },
    way: [
      "Control+n",
      { see: TASK },
      ...press(button("Claude Code", { in: TASK })),
      down(menuitem("Codex")),
      "Enter",
    ],
    end: [{ on: button("Codex", { in: TASK }) }],
  },
  {
    ...{ name: "Choose where a task works", section: "12.10", where: "pro", start: "ask" },
    way: ["Control+n", { see: TASK }, tabTo(radio("A copy")), "ArrowRight"],
    end: [{ see: radio("This folder", { checked: true }) }, { on: radio("This folder") }],
  },
  {
    ...{ name: "Leave a new task", section: "12.10", where: "pro", start: "ask" },
    way: ["Control+n", { see: TASK }, "Escape"],
    end: [{ gone: TASK }],
    also: [button("Cancel", { in: TASK }), button("Close")],
  },
  {
    ...{ name: "Make the repository a new task needs", section: "12.10", where: "pro" },
    start: "nogit",
    open: { answers: { "git.init": done({ commit: "a".repeat(40), branch: "main", files: 14 }) } },
    way: ["Control+n", { see: FIRST_COMMIT }, ...press(button(/./, { in: FIRST_COMMIT }))],
    end: [{ call: "git.init" }, { gone: button("Make a repository here") }],
    also: [button("Make a repository here", { in: FIRST_COMMIT })],
  },
  {
    ...{ name: "Say what a first commit has and whose it is", section: "12.10", where: "pro" },
    start: "nogit",
    open: {
      answers: {
        ...openOf("pro-first-commit")?.answers,
        "git.init": done({ commit: "a".repeat(40), branch: "main", files: 199 }),
      },
    },
    way: [
      "Control+n",
      { see: FIRST_COMMIT },
      tabTo(checkbox(/^\.env/, { in: FIRST_COMMIT })),
      " ",
      tabTo(textbox("Name", { in: FIRST_COMMIT })),
      { type: "One" },
      tabTo(textbox("E-mail", { in: FIRST_COMMIT })),
      { type: "one@example.com" },
      "Enter",
    ],
    end: [
      {
        call: "git.init",
        with: { ignore: ["node_modules"], name: "One", email: "one@example.com" },
      },
    ],
    also: [checkbox(/^node_modules/, { in: FIRST_COMMIT })],
  },
];

const LIST_TASK = row(/^Group expense list by month/, { in: TIMELINE });
/** The rows of the timeline are gone below 760 pixels, and the finder knows every task. */
const toWork: Step[] = [
  {
    wide: [into(TIMELINE), tabTo(TRACK), down(LIST_TASK), "Enter"],
    narrow: find("Group expense", option(/Group expense list by month/)),
  },
  toProperties,
];
const WORK: Line[] = [
  {
    ...{ name: "Tell work that runs something", section: "14.7", where: "pro", start: "work" },
    open: { answers: { "session.send": done() } },
    way: [
      ...toWork,
      tabTo(textbox("Message to Claude Code")),
      { type: "Newest month first" },
      "Enter",
    ],
    end: [{ call: "session.send" }, { on: textbox("Message to Claude Code") }],
    also: [button("Send")],
  },
  {
    ...{ name: "Read the messages of work", section: "14.7", where: "pro", start: "work" },
    way: [...toWork, tabTo(list("Messages")), "Home"],
    end: [{ on: list("Messages") }],
  },
  {
    ...{ name: "See the changes of work", section: "14.7", where: "pro", start: "work" },
    way: [...toWork, ...press(button("Show changes"))],
    end: [{ see: tab(/^Changes/, { selected: true }) }],
  },
  {
    ...{ name: "Stop work", section: "14.7", where: "pro", start: "work" },
    open: { answers: { "coderun.cancel": done(), "session.stop": done() } },
    way: [
      ...toWork,
      ...press(button("Stop", { in: PROPERTIES_IN })),
      { see: dialog("Stop this work?") },
      ...press(button("Stop", { in: dialog("Stop this work?") })),
    ],
    end: [{ call: "coderun.cancel" }],
  },
  {
    ...{ name: "Try work again that failed", section: "14.7", where: "pro", start: "failed" },
    open: { answers: { "coderun.retry": done() } },
    way: [...toWork, ...press(button("Try again", { in: PROPERTIES_IN }))],
    end: [{ call: "coderun.retry" }],
  },
  {
    ...{ name: "Discard work that failed", section: "14.7", where: "pro", start: "failed" },
    open: { answers: { "coderun.reject": done() } },
    way: [
      ...toWork,
      ...press(button("Discard", { in: PROPERTIES_IN })),
      { see: dialog("Discard this work?") },
      ...press(button("Discard", { in: dialog("Discard this work?") })),
    ],
    end: [{ call: "coderun.reject" }],
  },
];

const COMPARE = tab("csv.mjs");
const TWO: Line[] = [
  {
    ...{
      name: "Read two versions beside each other",
      section: "12.10",
      where: "pro",
      start: "ask",
    },
    way: [...press(OTHER), { see: COMPARE }, into(VIEWS), tabTo(table(/^Versions of/))],
    end: [{ on: table(/^Versions of/) }],
    // What the project has now and why an example fails are read whole in their cell.
    also: [
      COMPARE,
      group(/^Code: /),
      group(/./, { in: table(/^Versions of/) }),
      button(/^(Previous|Next) file$/),
    ],
  },
  {
    ...{ name: "Close the comparison", section: "12.10", where: "pro", start: "ask" },
    way: [...press(OTHER), { see: COMPARE }, into(VIEWS), tabTo(COMPARE), "Delete"],
    end: [{ gone: COMPARE }, { on: tab("Map") }],
    narrow: { end: [{ gone: COMPARE }, { on: SHOWN }] },
    also: [button("Close csv.mjs")],
  },
];

// ---- the first setup ------------------------------------------------------------------------------

const NEXT = press(button("Next"));

// The files of Codex that a Connect could not write, each with its repair (docs/inside.md section 10).
const HOOKS = "~/.codex/hooks.json";
const UNREAD = button(`Open it: ${BROKEN.path}`);
const LOCKED = button(`Make it writable: ${HOOKS}`);
const AGAIN = button(/^Try again: /);
const TEXT = region("Text of config.toml");
const FIELD = textbox("Text of config.toml");
/** A Connect of Codex fails at four files. Each repair succeeds at its own one. */
async function cannotWrite(view: View): Promise<void> {
  const failed = await failedFiles(view);
  const agents = await view.page.evaluate(() => window.harness.sample.agents);
  const left = (repair: string) => failed.filter((one) => one.repair !== repair);
  await view.answer("agents", { result: agents });
  await view.answer("connect", { result: { agents, failed } });
  await view.answer("writable", { result: { agents, failed: left("writable") } });
  await view.answer("agentFile", { result: { text: BROKEN.text, hash: "0a".repeat(32) } });
  await view.answer("agentFileSave", { result: { hash: "0b".repeat(32) } });
}
const SETUP: Line[] = [
  {
    ...{ name: "Choose how much to see", section: "13", where: "setup", start: "setup:mode:lite" },
    way: [tabTo(radio(/^Lite/)), "ArrowRight"],
    end: [{ see: radio(/^Pro/, { checked: true }) }, { on: radio(/^Pro/) }],
  },
  {
    ...{ name: "Choose the brightness in the setup", section: "13", where: "setup" },
    start: "setup:mode:lite",
    way: [tabTo(radio("Light")), "ArrowRight"],
    end: [{ see: radio("Dark", { checked: true }) }, { on: radio("Dark") }],
    also: [radio("Match system")],
  },
  {
    ...{
      name: "Go to the agents and back",
      section: "13",
      where: "setup",
      start: "setup:mode:lite",
    },
    way: [...NEXT, { see: button("Connect and open") }, ...press(button("Back"))],
    end: [{ see: button("Next") }],
  },
  {
    ...{ name: "Choose which agents to connect", section: "13", where: "setup" },
    start: "setup:agents:lite",
    way: [...NEXT, tabTo(checkbox(/Cursor$/)), " "],
    end: [{ see: checkbox(/Cursor$/, { checked: false }) }, { on: checkbox(/Cursor$/) }],
    also: [checkbox(/^Connect /)],
  },
  {
    ...{
      name: "See which files change",
      section: "13",
      where: "setup",
      start: "setup:agents:lite",
    },
    way: [...NEXT, ...press(button(/settings files$/))],
    end: [
      { see: button(/settings files$/, { expanded: true }) },
      { on: button(/settings files$/) },
    ],
  },
  {
    ...{ name: "Connect the agents", section: "13", where: "setup", start: "setup:agents:pro" },
    open: { answers: { connect: done({ agents: [], failed: [] }) } },
    way: [...NEXT, ...press(button("Connect and open"))],
    end: [{ act: "connect" }],
  },
  {
    ...{ name: "Open LEMON without connecting", section: "13", where: "setup" },
    start: "setup:agents:lite",
    way: [...NEXT, ...press(button("Later"))],
    end: [{ act: "settings", with: { change: { setup: true } } }],
  },
  {
    ...{ name: "Open LEMON although a file could not be written", section: "13", where: "setup" },
    start: "setup:agents:lite",
    happens: async (view) => {
      const agents = await view.page.evaluate(() => window.harness.sample.agents);
      const failed = [{ agent: "codex", path: "~/.codex/hooks.json", reason: "Read-only" }];
      await view.answer("connect", { result: { agents, failed } });
    },
    way: [
      ...NEXT,
      ...press(button("Connect and open")),
      { see: button("Open LEMON") },
      ...press(button("Open LEMON")),
    ],
    end: [{ act: "settings", with: { change: { setup: true } } }],
  },
  {
    ...{
      name: "Sign in to an agent",
      section: "13",
      where: "setup",
      start: "setup:agents:pro:mixed",
    },
    way: [...NEXT, ...press(button("Sign in: Codex"))],
    end: [{ act: "signIn", with: { agent: "codex" } }],
  },
  {
    ...{ name: "Read how to install an agent", section: "13", where: "setup" },
    start: "setup:agents:lite:mixed",
    way: [...NEXT, ...press(button("How to install: Cursor"))],
    end: [{ act: "install", with: { agent: "cursor" } }],
  },
  {
    ...{ name: "Look for the agents again", section: "13", where: "setup" },
    start: "setup:agents:pro:mixed",
    way: [...NEXT, ...press(button("Check again"))],
    end: [{ act: "agents" }],
  },
  {
    ...{ name: "Make a settings file writable in the setup", section: "13", where: "setup" },
    start: "setup:agents:pro",
    happens: (view) => cannotWrite(view),
    way: [...NEXT, ...press(button("Connect and open")), { see: LOCKED }, ...press(LOCKED)],
    end: [{ act: "writable", with: { agent: "codex", path: HOOKS } }, { gone: LOCKED }],
  },
  {
    ...{ name: "Repair a settings file in the setup", section: "13", where: "setup" },
    start: "setup:agents:pro",
    happens: (view) => cannotWrite(view),
    way: [
      ...[...NEXT, ...press(button("Connect and open")), { see: UNREAD }, ...press(UNREAD)],
      ...[{ see: TEXT }, ...press(button("Edit")), { see: FIELD }],
      ...[{ type: "#" }, "Escape", backTo(button("Save")), "Enter"],
    ],
    end: [{ act: "agentFileSave", with: { agent: "codex", path: BROKEN.path } }, { gone: TEXT }],
  },
];

// ---- the settings ---------------------------------------------------------------------------------

const PAGES = list("Pages", { in: SETTINGS_DIALOG });
const page = (name: string): Step[] => [
  "Control+,",
  { see: button("General", { in: PAGES }) },
  tabTo(button(/./, { in: PAGES })),
  ...(name === "General" ? [] : [down(button(name, { in: PAGES })), "Enter"]),
];
const inSettings = { where: "settings", start: "ask", open: SETTINGS } as const;
const answering = (answers: Record<string, Canned>) => ({
  open: { ...SETTINGS, answers: { ...SETTINGS.answers, ...answers } },
});
const EMPTY_ONE = dialog("Empty the records of shop-web?");
const licenses = Array.from(
  { length: 60 },
  (_, i) =>
    `${"=".repeat(78)}\n[npm] package-${i} 1.0.${i}\nLicense: MIT\n\n--- LICENSE ---\nText ${i}\n`,
).join("\n");
const withLicenses = answering({
  about: done({
    ...{ version: "0.1.0", licenses, sandbox: true, folder: "~/.local/share/lemonade" },
  }),
});

/** The time from which one key leads to `Until I answer`. Codex is connected, before and after it. */
const waitsLong = {
  ...answering({ "app.settings": done({ codexWaitMs: 540_000 }) }),
  happens: async (view: View) => {
    const agents = await view.page.evaluate(() => window.harness.sample.agents);
    await view.answer("connect", { result: { agents, failed: [] } });
  },
};
const ASKS_ONCE = group(/^Codex then asks once/);
const withBroken = { ...inSettings, open: PART, happens: cannotWrite } as const;
const connectCodex = [...page("Agents"), ...press(button("Connect: Codex"))];
const openFile = [...connectCodex, { see: UNREAD }, ...press(UNREAD), { see: TEXT }];
/** Something was typed, so that it can be lost. */
const editFile: Step[] = [...openFile, ...press(button("Edit")), { see: FIELD }, { type: "#" }];
const DISCARDS = group("Discard the changes to config.toml?");
const NEW_RULE = group("Add a rule");
const newRule: Step[] = [...page("Rules"), ...press(button("Add a rule")), { see: NEW_RULE }];
const withNewRule = (match: ApprovalRule["match"]) =>
  answering({ "rule.add": done({ rules: [ruleOf("r-new", { match })] }) });
const REMOVES = group("Remove LEMON from this computer?");

const THE_SETTINGS: Line[] = [
  {
    ...{ name: "Open the settings and close them with the keys", section: "14.4", ...inSettings },
    way: ["Control+,", { see: SETTINGS_DIALOG }, "Control+,"],
    end: [{ gone: SETTINGS_DIALOG }],
  },
  {
    ...{ name: "Open the settings and leave them", section: "14.4", ...inSettings },
    way: [tabTo(button("Settings", { in: BAR })), "Enter", { see: SETTINGS_DIALOG }, "Escape"],
    end: [{ gone: SETTINGS_DIALOG }, { on: button("Settings", { in: BAR }) }],
    also: [button("Close", { in: SETTINGS_DIALOG }), button(/./, { in: PAGES })],
  },
  {
    ...{ name: "Choose the mode in the settings", section: "14.4", ...inSettings },
    way: [...page("General"), tabTo(radio(/^(Lite|Pro)$/, { in: SETTINGS_DIALOG })), "ArrowRight"],
    end: [{ act: "settings" }],
  },
  // What each mode shows (docs/canvas-timeline.md 2). The sample has the map and the workbench.
  {
    ...{ name: "Choose what Lite shows", section: "14.4", ...inSettings },
    way: [...page("General"), tabTo(radio("Plan map")), "ArrowLeft"],
    end: [{ act: "settings", with: { change: { screens: { lite: "canvas", pro: "workbench" } } } }],
    also: [radio("Canvas")],
  },
  {
    ...{ name: "Choose what Pro shows", section: "14.4", ...inSettings },
    way: [...page("General"), tabTo(radio("Workbench")), "ArrowLeft"],
    end: [{ act: "settings", with: { change: { screens: { lite: "map", pro: "timeline" } } } }],
    also: [radio("Timeline")],
  },
  {
    ...{ name: "Choose the language", section: "14.4", ...inSettings },
    way: [...page("General"), tabTo(radio("Match system")), "ArrowRight"],
    end: [{ act: "settings", with: { change: { language: "en" } } }],
    also: [radio(/^(English|한국어)$/)],
  },
  {
    ...{ name: "Choose the brightness", section: "14.4", ...inSettings },
    way: [...page("General"), tabTo(radio("By mode")), "ArrowRight"],
    end: [{ act: "settings", with: { change: { brightness: "system" } } }],
    also: [radio(/^(Light|Dark|Match system)$/)],
  },
  {
    ...{ name: "Choose what is notified", section: "14.4", ...inSettings },
    way: [...page("General"), tabTo(checkbox("A request arrives")), " "],
    end: [{ act: "settings" }, { on: checkbox("A request arrives") }],
    also: [checkbox("A plan is finished")],
  },
  {
    ...{ name: "Choose how long Codex waits", section: "14.4", ...inSettings },
    ...answering({ "app.setSettings": done({ codexWaitMs: 120_000 }) }),
    way: [...page("General"), tabTo(radio("1 min")), "ArrowRight"],
    end: [{ on: radio("2 min") }],
    also: [radio(/^(30 s|5 min)$/)],
  },
  {
    ...{ name: "Have Codex wait until the answer", section: "14.4", ...inSettings },
    ...waitsLong,
    way: [...page("General"), tabTo(radio("9 min")), "ArrowRight", ...press(button("Use it"))],
    end: [
      { call: "app.settings", with: { codexWaitMs: 86_400_000 } },
      { act: "connect", with: { agents: ["codex"] } },
      { on: radio("Until I answer") },
    ],
  },
  {
    ...{ name: "Leave how long Codex waits as it is", section: "14.4", ...inSettings },
    ...waitsLong,
    way: [
      ...[...page("General"), tabTo(radio("9 min")), "ArrowRight", { see: ASKS_ONCE }],
      ...press(button("Cancel", { in: ASKS_ONCE })),
    ],
    end: [{ gone: ASKS_ONCE }, { on: radio("9 min") }],
  },
  {
    ...{ name: "Give a project its check command", section: "12.2", ...inSettings },
    ...answering({ "app.checks": done({ set: "npm run check", found: null }) }),
    way: [
      ...page("General"),
      tabTo(textbox("Check command of expense-cli")),
      { type: "npm run check" },
      "Enter",
    ],
    end: [
      { call: "app.checks", with: { project: "w-expense-cli", command: "npm run check" } },
      { on: textbox("Check command of expense-cli") },
    ],
    also: [textbox(/^Check command of /)],
  },
  {
    ...{ name: "Look for a newer version", section: "14.12", ...inSettings },
    way: [...page("General"), ...press(button("Look now"))],
    end: [{ act: "update", with: { what: "look" } }, { on: button("Look now") }],
  },
  {
    ...{ name: "Choose whether LEMON looks by itself", section: "14.12", ...inSettings },
    way: [...page("General"), tabTo(toggle("Look for a newer version")), " "],
    end: [
      { act: "settings", with: { change: { updates: false } } },
      { on: toggle("Look for a newer version") },
    ],
  },
  {
    ...{ name: "Choose the editor", section: "14.4", ...inSettings },
    way: [...page("General"), ...press(button(/^Open files in: /)), "ArrowUp", "Enter"],
    end: [{ act: "settings" }, { on: button(/^Open files in: /) }],
    also: [choice(/^(VS Code|System default)$/)],
  },
  {
    ...{ name: "Disconnect an agent", section: "14.4", ...inSettings },
    ...answering({ disconnect: done({ agents: [], failed: [] }) }),
    way: [...page("Agents"), ...press(button("Disconnect: Claude Code"))],
    end: [{ act: "disconnect", with: { agents: ["claude-code"] } }],
    also: [button(/^(Connect|Disconnect|Sign in|How to install): /)],
  },
  {
    ...{ name: "See the settings files of an agent", section: "14.4", ...inSettings },
    way: [...page("Agents"), ...press(button(/settings files$/))],
    end: [{ see: button(/settings files$/, { expanded: true }) }],
  },
  {
    ...{ name: "Choose whether new conversations connect", section: "5.2", ...inSettings },
    ...answering({ "app.joins": done() }),
    way: [...page("Agents"), tabTo(toggle("Connect new conversations of expense-cli")), " "],
    end: [
      { call: "app.joins", with: { project: "w-expense-cli", joins: false } },
      { on: toggle("Connect new conversations of expense-cli") },
    ],
    also: [toggle(/^Connect new conversations of /)],
  },
  {
    ...{ name: "Make a settings file writable", section: "4.8", ...withBroken },
    way: [...connectCodex, { see: LOCKED }, ...press(LOCKED)],
    end: [{ act: "writable", with: { agent: "codex", path: HOOKS } }, { gone: LOCKED }],
  },
  {
    ...{ name: "Try a settings file again", section: "4.8", ...withBroken },
    way: [...connectCodex, { see: AGAIN }, ...press(AGAIN)],
    end: [{ act: "connect", with: { agents: ["codex"] } }, { on: AGAIN }],
  },
  {
    ...{ name: "Read a settings file and go back", section: "4.8", ...withBroken },
    way: [...openFile, ...press(button("Back", { in: SETTINGS_DIALOG }))],
    end: [{ gone: TEXT }, { on: UNREAD }],
  },
  // In the field Tab writes an indent, so the way out of it is Escape or Shift Tab (15.4).
  {
    ...{ name: "Change a settings file and save it", section: "4.8", ...withBroken },
    way: [...editFile, "Tab", "Escape", { see: TEXT }, backTo(button("Save")), "Enter"],
    end: [
      { act: "agentFileSave", with: { agent: "codex", path: BROKEN.path } },
      { gone: FIELD },
      { on: TEXT },
    ],
  },
  {
    ...{ name: "Save a settings file with the keys", section: "4.8", ...withBroken },
    way: [...editFile, "Control+s"],
    end: [{ act: "agentFileSave", with: { agent: "codex", path: BROKEN.path } }, { on: TEXT }],
  },
  {
    ...{ name: "Take back the changes of a settings file", section: "4.8", ...withBroken },
    way: [
      ...[...editFile, backTo(button("Discard")), "Enter", { see: DISCARDS }],
      ...[backTo(button("Discard", { in: DISCARDS })), "Enter"],
    ],
    end: [{ gone: FIELD }, { on: TEXT }],
  },
  {
    ...{ name: "Keep the changes of a settings file", section: "4.8", ...withBroken },
    way: [...editFile, backTo(button("Discard")), "Enter", { see: DISCARDS }, "Enter"],
    end: [{ gone: DISCARDS }, { on: FIELD }],
    also: [button("Keep editing", { in: DISCARDS })],
  },
  {
    ...{ name: "Read a settings file again that changed meanwhile", section: "4.8", ...withBroken },
    happens: async (view) => {
      await cannotWrite(view);
      await view.answer("agentFileSave", { error: { kind: "stale", message: "It changed." } });
    },
    way: [
      ...[...editFile, "Control+s", { see: button("Reload") }, backTo(button("Reload")), "Enter"],
      ...[{ see: DISCARDS }, backTo(button("Discard", { in: DISCARDS })), "Enter"],
    ],
    end: [{ gone: button("Reload") }, { on: FIELD }],
  },
  {
    ...{ name: "See the rules of another project", section: "14.4", ...inSettings },
    way: [
      ...page("Rules"),
      ...press(button(/^Project: /, { in: SETTINGS_DIALOG })),
      down(choice("shop-web")),
      "Enter",
    ],
    end: [
      { see: button("Project: shop-web", { in: SETTINGS_DIALOG }) },
      { on: button("Project: shop-web", { in: SETTINGS_DIALOG }) },
    ],
  },
  {
    ...{ name: "Remove a rule", section: "7.9", ...inSettings },
    ...answering({ "approval.removeRule": done() }),
    way: [...page("Rules"), ...press(button("Remove npm test …"))],
    end: [{ call: "approval.removeRule", with: { rule: "r1" } }],
    also: [button(/^Remove (npm|test)/)],
  },
  {
    ...{ name: "Make a rule for a command", section: "7.9", ...inSettings },
    ...withNewRule({ commandPrefix: ["npm", "run", "build"] }),
    way: [...newRule, { type: "npm run build" }, "Enter"],
    end: [
      {
        call: "rule.add",
        with: { project: "w-expense-cli", what: { command: "npm run build" } },
      },
      { gone: NEW_RULE },
      { on: row(/^npm run build/) },
    ],
    // The rule that was made has the focus, and with it every row can have it.
    also: [textbox("A command"), row(/, (command|edits in this folder)$/)],
  },
  {
    ...{ name: "Make a rule for a folder in all projects", section: "7.9", ...inSettings },
    ...withNewRule({ pathGlob: "docs/**" }),
    way: [
      ...[...newRule, backTo(radio("A command")), "ArrowRight"],
      ...[tabTo(textbox("A file or folder")), { type: "docs/" }],
      ...[tabTo(radio(/^In this project/)), "ArrowDown", ...press(button("Add"))],
    ],
    end: [{ call: "rule.add", with: { project: null, what: { path: "docs/" } } }],
    also: [radio(/^(A file or folder|In all projects)$/)],
  },
  {
    ...{ name: "Leave a new rule", section: "7.9", ...inSettings },
    way: [...newRule, "Escape"],
    end: [{ gone: NEW_RULE }, { on: button("Add a rule") }],
    also: [button("Cancel", { in: NEW_RULE })],
  },
  {
    ...{ name: "Show the folder of the records", section: "14.4", ...inSettings },
    way: [...page("Records"), ...press(button(/^Show/, { in: region("Records") }))],
    end: [{ act: "data" }],
  },
  {
    ...{ name: "Empty the records of a project", section: "14.4", ...inSettings },
    ...answering({ "app.empty": done({ bytes: 0, projects: [] }) }),
    way: [
      ...page("Records"),
      ...press(button("Empty shop-web")),
      { see: EMPTY_ONE },
      ...press(button("Empty", { in: EMPTY_ONE })),
    ],
    end: [{ call: "app.empty", with: { project: "w-shop-web" } }, { gone: EMPTY_ONE }],
    also: [button(/^Empty /)],
  },
  {
    ...{ name: "Keep the records", section: "14.4", ...inSettings },
    way: [...page("Records"), ...press(button("Empty shop-web")), { see: EMPTY_ONE }, "Enter"],
    end: [{ gone: EMPTY_ONE }, { on: button("Empty shop-web") }],
  },
  {
    ...{ name: "Read a license", section: "14.4", ...inSettings, ...withLicenses },
    way: [
      ...page("About"),
      ...press(button(/^Show/, { in: region("About") })),
      { type: "package-7" },
      tabTo(listbox(/./, { in: SETTINGS_DIALOG })),
      "ArrowDown",
      "Enter",
    ],
    end: [{ see: button("All licenses") }],
  },
  {
    ...{ name: "Remove LEMON and its records", section: "14.12", ...inSettings },
    ...answering({ removal: done(REMOVAL) }),
    way: [
      ...[...page("About"), ...press(button("Remove LEMON…")), { see: REMOVES }],
      ...[tabTo(checkbox(/^Delete the records too/)), " "],
      ...press(button("Remove LEMON", { in: REMOVES })),
    ],
    end: [{ act: "remove", with: { records: true } }],
  },
  {
    ...{ name: "Keep LEMON", section: "14.12", ...inSettings },
    ...answering({ removal: done(REMOVAL) }),
    way: [
      ...[...page("About"), ...press(button("Remove LEMON…")), { see: REMOVES }],
      ...press(button("Cancel", { in: REMOVES })),
    ],
    end: [{ gone: REMOVES }, { on: button("Remove LEMON…") }],
  },
];

// ---- the computers ------------------------------------------------------------------------------

const OFFER = group("Add a computer");
const JOIN = group("Enter a code");
const STUDIO = "Pair studio again";
const REMOVES_NAS = group("Remove nas?");
const inComputers = {
  ...inSettings,
  happens: async (view: View) => {
    const computers = computersAt(await nowOf(view));
    await tellComputers(view, computers);
    await view.answer("pairOffer", { result: await offerNow(view) });
    await view.answer("pairJoin", { result: computers[0] });
  },
} as const;
/** Two computers have the same repository, and each has a plan of it (docs/inside.md section 9.3). */
const withPlans = {
  ...inSettings,
  open: WITH_REPOSITORIES,
  happens: (view: View) => pairProjects(view),
} as const;
const KEEP_HERE = button("Keep the plan of this computer");
const KEEPS = group(/^Keep the plan of this computer/);

const THE_COMPUTERS: Line[] = [
  {
    ...{ name: "Show this computer to another one", section: "14.13", ...inComputers },
    way: [...page("Computers"), ...press(button("Add a computer"))],
    end: [{ act: "pairOffer" }, { on: OFFER }],
  },
  {
    ...{ name: "Take the code of this computer back", section: "14.13", ...inComputers },
    way: [
      ...[...page("Computers"), ...press(button("Add a computer")), { see: OFFER }],
      ...press(button("Cancel", { in: OFFER })),
    ],
    end: [{ act: "pairCancel" }, { on: button("Add a computer") }],
  },
  {
    ...{ name: "Pair with the code of another computer", section: "14.13", ...inComputers },
    way: [
      ...[...page("Computers"), ...press(button("Enter a code"))],
      ...[{ see: JOIN }, { type: "100.64.1.7:47110" }],
      ...[tabTo(textbox("Code")), { type: "k7qm-4xtr" }, ...press(button("Pair"))],
    ],
    end: [
      { act: "pairJoin", with: { address: "100.64.1.7:47110", code: "K7QM4XTR" } },
      { on: group("Pair a computer") },
    ],
    also: [textbox("Address")],
  },
  {
    ...{ name: "Leave the code of another computer", section: "14.13", ...inComputers },
    way: [...page("Computers"), ...press(button("Enter a code")), { see: JOIN }, "Escape"],
    end: [{ gone: JOIN }, { on: button("Enter a code") }],
    also: [button("Cancel", { in: JOIN })],
  },
  {
    ...{ name: "Pair a computer again", section: "14.13", ...inComputers },
    way: [
      ...[...page("Computers"), ...press(button(STUDIO)), { see: group(STUDIO) }],
      ...press(button("Add a computer")),
    ],
    end: [{ act: "pairOffer", with: { replace: "h-0000000000000014" } }],
    also: [button("Cancel", { in: group(STUDIO) })],
  },
  {
    ...{ name: "Remove a computer", section: "14.13", ...inComputers },
    way: [
      ...[...page("Computers"), ...press(button("Remove nas")), { see: REMOVES_NAS }],
      ...press(button("Remove", { in: REMOVES_NAS })),
    ],
    end: [
      { act: "pairRemove", with: { ref: "h-0000000000000012" } },
      { gone: button("Remove nas") },
      { on: group("Paired computers") },
    ],
    also: [button(/^Remove /, { in: group("Paired computers") })],
  },
  {
    ...{ name: "Keep a computer", section: "14.13", ...inComputers },
    way: [
      ...[...page("Computers"), ...press(button("Remove nas")), { see: REMOVES_NAS }],
      ...press(button("Cancel", { in: REMOVES_NAS })),
    ],
    end: [{ gone: REMOVES_NAS }, { on: button("Remove nas") }],
  },
  {
    ...{ name: "Choose which plan of two computers goes on", section: "14.13", ...withPlans },
    way: [
      ...[...page("Computers"), { see: KEEP_HERE }, ...press(KEEP_HERE), { see: KEEPS }],
      ...press(button("Keep", { in: KEEPS })),
    ],
    end: [{ gone: KEEPS }, { on: item(/^Also on macbook-air.*The plan is on this computer\./) }],
    also: [button(/^Keep the plan of /)],
  },
  {
    ...{ name: "Leave the plans of two computers as they are", section: "14.13", ...withPlans },
    way: [
      ...[...page("Computers"), { see: KEEP_HERE }, ...press(KEEP_HERE), { see: KEEPS }],
      ...press(button("Cancel", { in: KEEPS })),
    ],
    end: [{ gone: KEEPS }, { on: KEEP_HERE }],
  },
  {
    ...{ name: "Choose whether this computer stays reachable", section: "14.13", ...inComputers },
    way: [...page("Computers"), tabTo(toggle("Stay reachable")), " "],
    end: [
      { act: "settings", with: { change: { reachable: true } } },
      { on: toggle("Stay reachable") },
    ],
  },
];

// ---- a notice, a version that does not fit, and the end -----------------------------------------------

const away = (view: View, wait = 0) =>
  view
    .send({ type: "host", host: { state: "away" } })
    .then(() =>
      wait > 0 ? view.page.getByRole("button", { name: "Start again" }).waitFor() : null,
    );
const untrusted: Change = ({ agents }) => {
  for (const agent of agents) if (agent.agent === "codex") agent.trust = "needed";
};
const kept: Change = (sample) => {
  sample.state.records = {
    code: "records.kept",
    args: { path: "~/journal.sqlite.damaged", at: 1 },
    text: "LEMON could not read its records and began new ones.",
  };
};
const NOTICE = region("Notice");
const ENDS = dialog("End the older LEMON?");
/** It was asked to end and is still there. */
const stays = {
  open: {
    ...openOf("lite-versions-stays"),
    answers: { ...SETTINGS.answers, olderHost: done({ version: "0.0.9", process: 1, running: 2 }) },
  },
};
const NOTICES: Line[] = [
  {
    ...{ name: "Start the background program again", section: "14.1", where: "notice" },
    start: "stopped",
    happens: (view) => away(view, 1),
    way: press(button("Start again")),
    end: [{ act: "start" }],
  },
  {
    ...{ name: "Hide a notice", section: "14", where: "notice", start: "trust" },
    open: { change: untrusted },
    way: press(button("Hide")),
    end: [{ gone: button("Hide") }],
  },
  {
    ...{ name: "Go on with a conversation that ended", section: "14.2" },
    ...{ where: "notice", start: "ended" },
    open: { answers: { "session.resume": done() } },
    way: press(button("Go on here")),
    end: [{ call: "session.resume" }],
  },
  {
    ...{ name: "Start a plan that nobody started", section: "14.11", where: "notice" },
    start: "lite:plan",
    open: { ...openOf("lite-proposed"), answers: { "session.send": done() } },
    way: press(button("Start", { in: NOTICE })),
    end: [{ call: "session.send", with: { text: "Start the plan" } }],
  },
  {
    ...{ name: "Install a newer version", section: "14.12", where: "notice", start: "ask" },
    happens: (view) => view.send({ type: "update", update: NEWER.found }),
    way: press(button("Update and restart")),
    end: [{ act: "update", with: { what: "apply" } }],
  },
  {
    ...{ name: "Read what a newer version has", section: "14.12", where: "notice", start: "ask" },
    happens: (view) => view.send({ type: "update", update: NEWER.found }),
    way: press(button("Release notes")),
    end: [{ act: "update", with: { what: "page" } }, { on: button("Release notes") }],
  },
  {
    ...{ name: "Try a newer version again", section: "14.12", where: "notice", start: "ask" },
    happens: (view) => view.send({ type: "update", update: NEWER.failed }),
    way: press(button("Try again", { in: NOTICE })),
    end: [{ act: "update", with: { what: "apply" } }],
  },
  {
    ...{ name: "Get a newer version from its page", section: "14.12", where: "notice" },
    start: "ask",
    happens: (view) => view.send({ type: "update", update: NEWER["found-elsewhere"] }),
    way: press(button("Download")),
    end: [{ act: "update", with: { what: "page" } }, { on: button("Download") }],
  },
  {
    ...{ name: "Show the records that were kept", section: "16.1", where: "notice", start: "ask" },
    open: { change: kept },
    way: press(button("Show the old file")),
    end: [{ act: "data" }, { on: button("Show the old file") }],
  },
  {
    ...{ name: "Hide the notice of kept records for good", section: "16.1", where: "notice" },
    start: "ask",
    open: { change: kept },
    way: press(button("Hide")),
    end: [{ act: "settings", with: { change: { keptClosed: 1 } } }],
  },
  {
    ...{ name: "Ask for the state again", section: "14.1", where: "notice", start: "ask" },
    open: { answers: { "app.state": { error: { message: "The list cannot be read." } } } },
    way: press(button("Try again")),
    end: [{ call: "app.state" }],
  },
  {
    ...{ name: "Start again beside an older LEMON", section: "14.3", where: "notice" },
    start: "versions",
    open: {
      host: { state: "failed", reason: "olderHost", version: "0.2.0" },
      answers: SETTINGS.answers,
    },
    way: press(button("Start again")),
    end: [{ act: "start" }],
  },
  {
    ...{ name: "End an older LEMON that stays", section: "14.3", where: "notice" },
    ...{ start: "versions", ...stays },
    way: [...press(button("End it")), { see: ENDS }, ...press(button("End it", { in: ENDS }))],
    end: [{ act: "endHost" }, { gone: ENDS }],
  },
  {
    ...{ name: "Let an older LEMON run", section: "14.3", where: "notice" },
    ...{ start: "versions", ...stays },
    way: [...press(button("End it")), { see: ENDS }, "Enter"],
    end: [{ gone: ENDS }, { on: button("End it") }],
    also: [button("Cancel", { in: ENDS })],
  },
  {
    ...{ name: "Close the window and let the work go on", section: "10.3", where: "both" },
    start: "ask",
    happens: (view) => view.send({ type: "closing", running: 1, unsaved: 0 }),
    way: [{ see: dialog(/^One task you started here/) }, "Enter"],
    end: [{ act: "close" }],
  },
  {
    ...{ name: "Stop the work and close the window", section: "10.3", where: "both", start: "ask" },
    happens: (view) => view.send({ type: "closing", running: 1, unsaved: 0 }),
    way: [{ see: dialog(/^One task you started here/) }, ...press(button("Stop it and close"))],
    end: [{ act: "close", with: { stop: true } }],
  },
  {
    ...{ name: "Stay in the window", section: "10.3", where: "both", start: "ask" },
    happens: (view) => view.send({ type: "closing", running: 1, unsaved: 0 }),
    way: [{ see: dialog(/^One task you started here/) }, "Escape"],
    end: [{ gone: dialog(/^One task you started here/) }],
  },
];

/** The panel of requests in Lite, for the controls a line does not name by their card. */
export const LITE_ASKS = side("Requests");

export const FUNCTIONS: readonly Line[] = [
  ...TITLE_BAR,
  ...PANELS,
  ...THE_MAP,
  ...THE_REQUESTS,
  ...THE_TREE,
  ...THE_FILE,
  ...CODE_MAP,
  ...PROPERTIES,
  ...THE_TIMELINE,
  ...THE_FINDER,
  ...THE_CHANGES,
  ...THE_DECISIONS,
  ...NEW_TASK,
  ...WORK,
  ...TWO,
  ...SETUP,
  ...THE_SETTINGS,
  ...THE_COMPUTERS,
  ...NOTICES,
];
