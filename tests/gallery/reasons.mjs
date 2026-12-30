// Why a picture of the app is not the draft, by state. `share` is what differed when the pictures were
// looked at: when more differs, the state is listed without a reason again. The sections are those of
// docs/desktop.md. The states of the real host have the time of their run in them, and room for it.
const MARKS = "marks of agents and some letters stand half a pixel beside those of the draft";
const NOTICE_GAP = "under a notice the first features stand closer by the rules of space (11.3)";
const HOOK = "Codex does not trust the hook in the sample, and the app says so above";
const BEHIND = `behind the settings ${NOTICE_GAP}`;
const VERSION = "the version is 0.1.0-beta.1";
const CARET = "the picture has no caret, and the focus is drawn with its ring of 2 px (15.4)";
const RING = "the field shows its ring as soon as the dialog opens (15.4)";
const PALE = "the buttons that cannot be pressed are as wide as those that can";
const LONG_NAME = "a long name leaves room for the check and takes two lines (11.2)";
const MOMENT =
  "the request that waits has its panel (11.7), the draft of a moment shows the map alone";
const PICKED = "the brightness that the mode does not have by itself is picked";

const SANDBOX = "the status bar says that Chromium's sandbox is off on this computer";
const MAP = "the map stands as its rules lay it out (12.3)";
const SCROLL = "the scroll bars are seen, and the labels of the timeline stand 1 px beside";
const PRO = [SANDBOX, MAP, SCROLL];
const FINISHED = "`Finished today` has the newest first and every agent of a task (12.4)";
const CALM = [...PRO, FINISHED, "the sample has one more short clip"];
const CALLS = "a request about a file shows the calls of that file (12.3)";
const FIRST = "the task that waits stands first (12.5)";
const DELETES = "the card says that the command deletes the folder `dist` (7.13)";

// States of chapter 14 that no draft shows. The nearest draft stands beside them.
const UNDRAWN = "no draft shows this state";
const NARROWER = "in a window this narrow the steps stand above the page (13)";
const FAILED = "two files could not be written, and the card says which and why (13)";
const AT_WORK = "nothing was lost, so the rest of the window is as at work";
const NOT_STARTED = "nothing is known of any project, so only the notice says something (14.1)";
const NAMES =
  "every name is longer than its place, and is cut with an ellipsis or set in two lines (11.2, 14.9)";

const SCRIPT =
  "nobody knows what a script of the project does, so its card has the reason and the rule (7.13)";

const REAL = "the project, the times and the events are those of a real host";
const YOUNG = "the timeline shows the minutes of a young day (12.5)";
const DONE = "`Finished today` has the steps that the plan of the real host calls done (12.4)";
const SET = "the language is picked, and files open in the program of the system";
const RULES = "the rules are those that came with the agents";
const CLOSED = "closed requests keep their lines";
const HOOK_BOX = "nobody trusted the hook of Codex, and the app says so above";
const REAL_PRO = [REAL, SANDBOX, YOUNG];

const of = (share, ...why) => ({ share, why: `${why.join("; ")}.` });

export const REASONS = {
  "lite-start": of(0.001, MARKS),
  "lite-run": of(0.001, MARKS),
  "lite-grow": of(0.002, MARKS),
  "lite-open": of(0.001, MARKS),
  "lite-far": of(0.001, MARKS),
  "lite-small": of(0.001, MARKS),
  "lite-plan": of(0.001, MARKS),
  "lite-ask": of(0.001, MARKS),
  "lite-pick": of(0.001, MARKS),
  "lite-question": of(0.001, MARKS),
  "lite-several": of(0.001, MARKS),
  "lite-cursor": of(0.017, DELETES, MARKS),
  "lite-terminal": of(0.001, MARKS),
  "lite-at-830": of(0.001, MARKS),
  "lite-at-850": of(0.001, MARKS),
  "lite-at-867": of(0.001, MARKS),
  "lite-at-871": of(0.072, MOMENT),
  "lite-at-873": of(0.088, MOMENT),
  "lite-at-878": of(0.002, MARKS),
  "lite-at-904": of(0.002, LONG_NAME, MARKS),
  "lite-done": of(0.002, LONG_NAME, MARKS),
  "lite-free": of(
    0.006,
    "without a plan nobody told how much of the step is done, and its line names a kind of work (8.7)",
  ),
  "lite-text": of(
    0.025,
    "beside the panel there is room for the widest gap between three blocks (11.3)",
    "the plan is longer than its box, which has a scroll bar",
  ),
  "lite-apply": of(0.004, "the sample says more about each file"),
  "lite-projects": of(
    0.005,
    "the menu asks which project to remove in a menu of its own (11.1)",
    "requests of every project stand in one list (11.7)",
  ),
  "lite-deny": of(0.003, CARET),
  "lite-always": of(0.018, "the menu stands 1 px lower, and its heading is not indented"),
  "lite-lost": of(0.002, PALE, MARKS),
  "lite-stopped": of(0.003, PALE, MARKS),
  "lite-closing": of(0.003, "the letters of the dialog stand half a pixel beside", MARKS),
  "lite-ended": of(0.051, NOTICE_GAP),
  "lite-cleared": of(0.05, NOTICE_GAP),
  "lite-trust": of(0.051, NOTICE_GAP, "the notice can be closed (14.5)"),
  "lite-proposed": of(0.067, "the request of the draft went with the turn (7.8)", NOTICE_GAP),
  "lite-ended-narrow": of(0.003, MARKS),
  "lite-long": of(
    0.044,
    "rows of blocks with two lines stand further apart (11.3)",
    "the goal has a name of its own (11.1)",
    "the name of the project is wider than 232 px (11.2)",
  ),
  "lite-versions": of(0.001, VERSION),
  "lite-settings-general": of(0.033, HOOK, BEHIND, PICKED),
  "lite-settings-agents": of(0.037, HOOK, BEHIND),
  "lite-settings-rules": of(
    0.031,
    HOOK,
    BEHIND,
    "the sample has a rule that ends with an ellipsis",
  ),
  "lite-settings-data": of(0.033, HOOK, BEHIND),
  "lite-settings-about": of(
    0.031,
    HOOK,
    BEHIND,
    VERSION,
    "the page says that Chromium's sandbox is off",
  ),
  "lite-settings-general-narrow": of(
    0.018,
    "the letters of the page stand half a pixel beside",
    PICKED,
  ),

  "setup-mode-lite": of(0.004, "the letters of the two small pictures stand half a pixel beside"),
  "setup-mode-pro": of(0.006, "the letters of the two small pictures stand half a pixel beside"),
  "setup-agents-lite": of(0.001, "Cursor has six files with its skill", MARKS),
  "setup-agents-pro": of(
    0.021,
    "Cursor has six files with its skill, and what is below stands lower",
    MARKS,
  ),
  "setup-agents-lite-mixed": of(0.002, "`Check again` stands beside the title (13)", MARKS),
  "setup-agents-pro-mixed": of(0.002, "`Check again` stands beside the title (13)", MARKS),
  "setup-agents-lite-files": of(0.001, "Cursor has six files with its skill", MARKS),

  "pro-first": of(0.002, SANDBOX, MARKS),
  "pro-empty": of(0.002, SANDBOX, MARKS),
  "pro-small": of(0.004, SANDBOX, SCROLL, MARKS),
  "pro-ask": of(0.05, ...PRO),
  "pro-branch": of(0.051, "the menu names the folder first and is 42 px narrower", ...PRO),
  "pro-always": of(0.052, "the heading of the menu is not indented", ...PRO),
  "pro-deny": of(0.052, CARET, ...PRO),
  "pro-calm": of(0.036, ...CALM),
  "pro-names": of(0.032, ...CALM),
  "pro-pmenu": of(
    0.048,
    "the menu can also remove a project (12.1)",
    "the picture is taken without a pointer on the menu",
    ...CALM,
  ),
  "pro-task": of(0.017, RING, ...CALM),
  "pro-nogit": of(0.018, RING, ...CALM),
  "pro-find": of(0.055, "the finder also finds `readLimits()`", CARET, ...CALM),
  "pro-menu": of(0.068, "the second menu is wider and stands beside its row", ...CALM),
  "pro-reach": of(0.037, "the properties name every test that reaches the file (12.4)", ...CALM),
  "pro-checks": of(
    0.079,
    "the properties go on after the checks (12.4)",
    "the change of the person has a track of its own (12.5)",
    ...CALM,
  ),
  "pro-rewind": of(
    0.067,
    "what went on longest stands first at an earlier time (12.5)",
    "`Live` can be pressed beside `Past`",
    ...PRO,
  ),
  "pro-work": of(0.047, "the task has the name that the sample gives it", ...CALM),
  "pro-question": of(0.039, CALLS, ...CALM),
  "pro-several": of(0.039, CALLS, ...CALM),
  "pro-text": of(0.038, CALLS, ...CALM),
  "pro-cursor": of(0.107, DELETES, FIRST, ...CALM),
  "pro-terminal": of(
    0.087,
    FIRST,
    "the way to the chosen file is open in the tree (12.2)",
    ...CALM,
  ),
  "pro-events": of(
    0.057,
    "the list has every event of the sample, also those of the last minutes",
    ...PRO,
  ),
  "pro-code": of(
    0.085,
    "a sheet begins two lines above the call that it is open for (12.3)",
    "`README.md` has a sheet too",
    ...PRO,
  ),
  "pro-far": of(
    0.095,
    SCRIPT,
    "the tree opens the way to all changes, though they do not fit (12.2)",
    "the map stands at 32% with `Names`, where everything fits (12.3)",
    ...PRO,
  ),
  "pro-reading": of(
    0.095,
    SCRIPT,
    "the tree opens the way to all changes, though they do not fit (12.2)",
    "the map stands at 32% with `Names`, where everything fits (12.3)",
    ...PRO,
  ),
  "pro-long": of(0.043, ...PRO),
  "pro-changes": of(
    0.024,
    "the list of files says `New file`",
    "the sample writes out what was assumed",
    SANDBOX,
    SCROLL,
  ),
  "pro-decisions": of(0.003, SANDBOX, SCROLL, MARKS),
  "pro-two": of(0.005, "the sample says more about each version", SANDBOX, SCROLL),
  "pro-apply": of(
    0.091,
    FIRST,
    "the sample says more about each file",
    "the card behind the dialog keeps its button",
    ...PRO,
  ),
  "pro-undo": of(0.131, "the preview is reached from the changes, which stand behind it", ...PRO),
  "pro-lost": of(0.037, PALE, ...PRO),
  "pro-stopped": of(0.039, PALE, ...PRO),
  "pro-ended": of(0.036, ...CALM),
  "pro-cleared": of(0.035, ...CALM),
  "pro-trust": of(0.037, "the notice can be closed (14.5)", ...CALM),
  "pro-closing": of(0.028, ...CALM),
  "pro-ended-narrow": of(
    0.054,
    "the task that was stopped stands below the one that waits, and the status bar counts one task less (12.5, 14.2)",
    SANDBOX,
    SCROLL,
  ),
  "pro-versions": of(0.001, VERSION),
  "pro-settings-general": of(0.039, HOOK, PICKED, ...CALM),
  "pro-settings-agents": of(0.043, HOOK, ...CALM),
  "pro-settings-rules": of(
    0.037,
    HOOK,
    "the sample has a rule that ends with an ellipsis",
    ...CALM,
  ),
  "pro-settings-data": of(0.039, HOOK, ...CALM),
  "pro-settings-about": of(
    0.037,
    HOOK,
    VERSION,
    "the page says that Chromium's sandbox is off",
    ...CALM,
  ),
  "pro-settings-general-narrow": of(
    0.018,
    "the letters of the page stand half a pixel beside",
    PICKED,
  ),

  "setup-mode-lite-1000": of(0.386, UNDRAWN, NARROWER),
  "setup-mode-pro-1000": of(0.452, UNDRAWN, NARROWER),
  "setup-mode-lite-700": of(0.578, UNDRAWN, NARROWER),
  "setup-mode-pro-700": of(0.665, UNDRAWN, NARROWER),
  "setup-agents-lite-1000": of(0.214, UNDRAWN, NARROWER),
  "setup-agents-pro-1000": of(0.182, UNDRAWN, NARROWER),
  "setup-agents-lite-700": of(0.464, UNDRAWN, NARROWER),
  "setup-agents-pro-700": of(0.432, UNDRAWN, NARROWER),
  "setup-agents-lite-failed": of(0.018, UNDRAWN, FAILED),
  "setup-agents-lite-failed": of(0.021, UNDRAWN, FAILED),
  "setup-agents-pro-failed": of(0.066, UNDRAWN, FAILED),
  "setup-versions-lite": of(
    0.265,
    UNDRAWN,
    "an older LEMON is at work, and the window says so before the first setup (14.3)",
  ),
  "setup-versions-pro": of(
    0.221,
    UNDRAWN,
    "an older LEMON is at work, and the window says so before the first setup (14.3)",
  ),
  "lite-versions-older": of(0.02, UNDRAWN, "an older LEMON is at work (14.3)", VERSION),
  "lite-versions-stays": of(
    0.021,
    UNDRAWN,
    "an older LEMON was asked to end and still runs (14.3)",
    VERSION,
  ),
  "lite-versions-records": of(
    0.02,
    UNDRAWN,
    "the records belong to a newer LEMON that is not installed (14.3)",
    VERSION,
  ),
  "pro-versions-older": of(0.008, UNDRAWN, "an older LEMON is at work (14.3)", VERSION),
  "pro-versions-stays": of(
    0.009,
    UNDRAWN,
    "an older LEMON was asked to end and still runs (14.3)",
    VERSION,
  ),
  "pro-versions-records": of(
    0.007,
    UNDRAWN,
    "the records belong to a newer LEMON that is not installed (14.3)",
    VERSION,
  ),
  "lite-not-started": of(0.078, UNDRAWN, NOT_STARTED),
  "lite-not-started-narrow": of(0.164, UNDRAWN, NOT_STARTED),
  "pro-not-started": of(0.12, UNDRAWN, NOT_STARTED, SANDBOX),
  "lite-records-full": of(0.038, UNDRAWN, "the disk is full (16.2)", AT_WORK),
  "lite-records-readonly": of(
    0.038,
    UNDRAWN,
    "the folder of the records cannot be written (16.2)",
    AT_WORK,
  ),
  "lite-records-kept": of(0.04, UNDRAWN, "damaged records were put aside (16.1)", AT_WORK),
  "lite-records-kept-narrow": of(
    0.293,
    UNDRAWN,
    "damaged records were put aside, and the notice names the file (16.1)",
  ),
  "pro-records-full": of(0.104, UNDRAWN, "the disk is full (16.2)", AT_WORK, ...PRO),
  "pro-records-readonly": of(
    0.104,
    UNDRAWN,
    "the folder of the records cannot be written (16.2)",
    AT_WORK,
    ...PRO,
  ),
  "pro-records-kept": of(0.106, UNDRAWN, "damaged records were put aside (16.1)", AT_WORK, ...PRO),
  "lite-refused": of(0.038, UNDRAWN, "a refusal stands in a notice", AT_WORK),
  "pro-refused": of(0.102, UNDRAWN, "a refusal stands in a notice", AT_WORK, ...PRO),
  "lite-names": of(0.044, UNDRAWN, NAMES),
  "lite-names-plan": of(0.021, UNDRAWN, NAMES),
  "lite-names-small": of(0.13, UNDRAWN, NAMES),
  "pro-failed": of(
    0.116,
    UNDRAWN,
    "a task that failed can be tried again or discarded (12.10)",
    ...CALM,
  ),
  "pro-talk": of(0.061, UNDRAWN, "an answer of 200 lines has a scroll bar (12.10)", ...CALM),
  "pro-large": of(
    0.104,
    UNDRAWN,
    "the project has 10,300 files, and the map and the tree stand as their rules lay them out (12.2, 12.3)",
    SANDBOX,
    SCROLL,
  ),

  "real-setup-mode": of(0.014, "the letters of the two small pictures stand half a pixel beside"),
  "real-setup-agents": of(0.011, "Cursor has six files with its skill", MARKS),
  "real-start": of(0.011, MARKS),
  "real-trust": of(0.114, "nobody has called yet, so there is no plan below the notice (11.9)"),
  "real-first-call": of(0.029, "a first call has done nothing yet, so there is no step (8.7)"),
  "real-call": of(0.031, "the conversation has changed one file and has one step (8.7)"),
  "real-plan": of(0.03, REAL, "one conversation tells the whole plan, so every step is its own"),
  "real-called-again": of(0.059, REAL, "a closed request keeps its line, and the panel its place"),
  "real-ask-lite": of(0.119, REAL, "one request waits, for another step"),
  "real-terminal-lite": of(
    0.104,
    REAL,
    "the conversation of Codex has no step in the plan",
    CLOSED,
  ),
  "real-cursor-lite": of(0.128, REAL, "the conversation of Cursor has no step in the plan", CLOSED),
  "real-ended-lite": of(
    0.082,
    REAL,
    "all steps are of the conversation that ended",
    CLOSED,
    NOTICE_GAP,
  ),
  "real-cleared-lite": of(0.065, REAL, "all steps are of the conversation that ended", NOTICE_GAP),
  "real-long-lite": of(
    0.069,
    REAL,
    "the host takes names of 40 letters",
    "it tells that the plan is a new one",
    "rows of blocks with two lines stand further apart (11.3)",
  ),
  "real-pro": of(0.125, ...REAL_PRO, DONE),
  "real-events": of(0.087, ...REAL_PRO, DONE),
  "real-map-names": of(0.123, ...REAL_PRO, DONE),
  "real-map-checks": of(
    0.126,
    ...REAL_PRO,
    "the checks passed, so there is nothing to run again (14.8)",
  ),
  "real-ask-pro": of(0.148, ...REAL_PRO, "one request waits"),
  "real-terminal-pro": of(0.131, ...REAL_PRO, CLOSED),
  "real-cursor-pro": of(0.144, ...REAL_PRO, CLOSED),
  "real-ended-pro": of(0.126, ...REAL_PRO, CLOSED),
  "real-cleared-pro": of(0.124, ...REAL_PRO, "all steps are of the conversation that ended"),
  "real-long-pro": of(
    0.162,
    ...REAL_PRO,
    DONE,
    "a box is as wide as its longest name may be (12.3)",
  ),
  "real-nogit": of(0.107, ...REAL_PRO, "the folder has one file, and no agent is connected"),
  "real-empty": of(0.02, REAL, SANDBOX),
  "real-reading": of(0.14, ...REAL_PRO, "nothing is known of the files yet"),
  "real-lost": of(0.135, ...REAL_PRO, DONE),
  "real-stopped": of(0.137, ...REAL_PRO, DONE),
  "real-silent": of(
    0.138,
    ...REAL_PRO,
    "the notice says that the program does not answer (16.2)",
    DONE,
  ),
  "real-back": of(0.129, ...REAL_PRO, DONE),
  "real-work": of(0.125, ...REAL_PRO, "the talk has just begun", HOOK_BOX),
  "real-closing": of(0.141, ...REAL_PRO, HOOK_BOX),
  "real-work-stopped": of(0.126, ...REAL_PRO, "the draft shows the task while it runs", HOOK_BOX),
  "real-settings-general-lite": of(0.032, "behind the settings stands a first call", PICKED, SET),
  "real-settings-agents-lite": of(
    0.041,
    "behind the settings stands a first call",
    "the agents of the box",
  ),
  "real-settings-rules-lite": of(0.035, "behind the settings stands a first call", RULES),
  "real-settings-data-lite": of(
    0.035,
    "behind the settings stands a first call",
    "the data of the box",
  ),
  "real-settings-about-lite": of(
    0.029,
    "behind the settings stands a first call",
    VERSION,
    "the page says that Chromium's sandbox is off",
  ),
  "real-settings-general-pro": of(
    0.102,
    "behind the settings stands a first call",
    ...REAL_PRO,
    PICKED,
    SET,
  ),
  "real-settings-agents-pro": of(
    0.111,
    "behind the settings stands a first call",
    ...REAL_PRO,
    "the agents of the box",
  ),
  "real-settings-rules-pro": of(
    0.104,
    "behind the settings stands a first call",
    ...REAL_PRO,
    RULES,
  ),
  "real-settings-data-pro": of(
    0.105,
    "behind the settings stands a first call",
    ...REAL_PRO,
    "the data of the box",
  ),
  "real-settings-about-pro": of(
    0.099,
    "behind the settings stands a first call",
    ...REAL_PRO,
    VERSION,
    "the page says that Chromium's sandbox is off",
  ),
};
