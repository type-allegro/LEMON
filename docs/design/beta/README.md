# LEMON beta: design mockups

Static mockups of the LEMON extension for the beta, for review before implementation. They show
what a person who rarely reads code sees in VS Code while Claude Code, Codex or Cursor works:
what the agent is doing now and why, where in the code, and how to stop it, approve or deny its
tools, steer it and revert what it did.

Nothing here is product code. The data is invented: a small TypeScript expense tracker CLI,
`expense-cli`, and for the large-repository case a monorepo `expense-platform` of 10 412 files.

## How to look at them

- `png/` holds every screen in 2026 Dark, 2026 Light and Dark High Contrast at 1600x1000:
  `<screen>-<state>-<theme>.png`. `png/audit.json` is the audit of those renders (below).
- `index.html` is the harness: open it in a browser, pick a screen and a theme. Each screen is
  also a page of its own: `screens/<screen>.html?theme=dark|light|hc&state=<state>`.
- `node docs/design/beta/render.mjs` regenerates `themes.css` and every PNG. It needs an
  installed VS Code (`LEMON_VSCODE_APP` points at its `resources/app` folder if it is not in
  `/usr/share/code`) and Playwright's Chromium. `--only=<screen>` renders one page.
- `node docs/design/beta/walkthrough.mjs` writes the five walkthrough images of the extension
  (`extension/media/walkthrough/<step>-<theme>.png`) at twice their CSS size, clipped from the
  elements of the mockup pages that each step shows; it needs Playwright's Chromium.

**Theme variables.** `themes.mjs` builds the `--vscode-*` variables a webview receives, the way
VS Code 1.147 does: the theme file and its include chain (`2026-dark.json` → `dark_modern.json`
→ `dark_plus.json` → `dark_vs.json`, `2026-light.json` → … → `light_vs.json`, `hc_black.json`),
then the defaults of VS Code's color registry for every color the theme leaves out (read from
the installed workbench bundle and evaluated with the registry's own transforms), then the
colors contributed by built-in extensions and by LEMON's `extension/package.json`
(`--vscode-lemon-*`), then the Linux font variables. Names follow VS Code's webview rule: the
first `.` of the color ID becomes `-`. A color that resolves to nothing is not emitted, exactly
as in VS Code, so screens must give fallbacks (High Contrast has no `list.activeSelectionBackground`,
no `statusBar.background`, no `diffEditor.insertedLineBackground`, and so on).

**Styling rule.** Screen CSS (`css/`) uses only `--vscode-*` variables; the short names at the
top of `css/lemon.css` (`--ok`, `--err`, `--warn`, `--muted`, `--actor` …) are aliases of them.
No screen branches on the theme. `js/state.js` only switches theme and state.

**Audit.** After each render `render.mjs` checks every visible text node: contrast against its
composited background (WCAG AA, 4.5:1, or 3:1 for large text), text cut off by a box that hides
overflow without an ellipsis, content spilling out of a bordered box, and text overlapping other
text. Disabled controls are exempt, as WCAG allows. Any finding fails the run. The last run:
57 renders, 0 findings.

## Information architecture

**One window at the center.** The LEMON session window is an editor tab (it can move to its own
window). It has three columns: the sessions, the selected session, and its context. Everything
else in LEMON is a way into it or a closer look from it. The selected session answers the five
second question from the top down: the header says who is working, on what, and in which state
(Running, Waiting for approval, Check failed); the Now strip says what it is doing, why, and where;
the timeline below tells the story so far; a pending approval sits at the bottom right above the
composer, where the eye ends and where the keyboard already is. The context rail shows where in
the code (a small Project Map with the edited and read nodes lit), the plan, risk signals,
tokens and cost, and the files changed.

**What things are called.** A _session_ is one agent conversation (a Claude Code session ID, a
Codex thread, a Cursor chat). An _episode_ is the work one prompt or message started inside a
session. A _Run_ is one task given to one or more agents in their own worktrees, merged,
verified, approved and applied once. A _step_ is LEMON's reading of the raw events: Plan,
Hypothesis, Cause, Decision, Verify, Fixed, Next. Every step and every claim says where it comes
from: **Fact** (recorded: an exit code, an edit, a prompt), **Agent claim** (the agent said so:
its todo list, plan update, reasoning summary, `report_step`, a noted assumption) or **LEMON
inference** (a rule, such as failed → edit → passed becomes Fixed). The label is always written;
the badge border repeats it for scanning (solid, dashed, dotted), so color is never the only cue.
Raw events stay one click away under each step instead of being the screen.

**Where things live.** The activity bar container opens on the Project Map, then Sessions,
Approvals, Changes and Decisions. The status bar shows running sessions, pending approvals,
the current risk, follow mode and the desktop connection; each opens the matching place. An
approval also arrives as a VS Code notification with Approve, Deny and Open session. In the
editor, follow mode opens the file the agent touches in a preview tab without taking focus,
lights the changed lines, and puts a CodeLens above them with Why, Diff and Revert this edit.
Project Map, Changes, Impact, Revert preview and Run open as editor tabs. Every place links to
the others: a map node to its Changes, Impact and Why; a step to its diff; a change to its
revert preview; an Impact to its tests.

**Safety model, shown the same everywhere.** Anything that writes to the person's files goes
preview → recheck → apply once: Revert (an edit, a file, an episode, a session, a Run) and Run
approval. The preview changes nothing; the recheck compares the files with what the preview saw;
apply happens once, and a second press returns the same result. When something moved in
between, the screen says what moved, that nothing was written, and offers the ways forward.

## Screens

| Screen                    | PNG                                                       | What it answers for the person                                                                                                              | Beta items              |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| a. Session window         | `session-live-*`, `session-new-task-*`                    | What is the agent doing, why, where; what is waiting for me; can I approve, deny, steer, pause, stop; what does it cost; is anything risky. | B02, B04, B08, B16, B17 |
| b. First run, no session  | `start-first-run-*`, `start-no-session-*`                 | What do I do first: connect agents, look at the map, start a task here or in a terminal; what I will see once it starts.                    | B02, B03, B15, B18      |
| c. Project Map            | `map-modules-*`, `map-files-*`, `map-clusters-*`          | How does the code flow from `bin/cli.ts`; which part is the agent editing or reading now; where it went; what failed; what was decided.     | B11                     |
| d. Changes                | `changes-episode-*`, `changes-run-*`, `changes-session-*` | What changed, by whom, in which step, for which instruction, is it verified, how sure is the attribution; what can I revert or apply.       | B12, B19                |
| e. Revert preview         | `revert-preview-*`, `revert-refused-*`                    | What exactly will a revert change; is it still safe; what happens when my own later edit is in the way.                                     | B14                     |
| f. Impact                 | `impact-symbol-*`                                         | What can this change break: commands people type, files, tests, decisions; run the related tests.                                           | B13                     |
| g. Run                    | `run-running-*`, `run-conflict-*`, `run-apply-*`          | How are the two agents doing; where do they collide; was the merged result tested; did it reach main once.                                  | B05                     |
| h. Sidebar and status bar | `sidebar-live-*`                                          | At a glance without the window: map, sessions, approvals, changes, decisions; status bar items; the approval notification; follow mode.     | B04, B07, B11, B15      |
| i. Desktop session        | `remote-connected-*`, `remote-reconnecting-*`             | What runs on `desktop`, from the laptop; is the link up; what was missed; what happens to an approval sent as the link dropped.             | B06                     |

## What this replaces in the current extension, and why

- **Agents tree, Episodes tree and the Episode panel** become the session window. The trees
  listed logs and the Episode panel replayed raw commands in order, so the person had to read
  shell lines to learn what happened (see the demo of 2026-12-18). The window leads with the
  state, the current step and its reason, and folds raw events under steps.
- **The Activity panel** (one line per event in the bottom panel) is dropped as a primary view.
  Its content lives under the steps of each session and in Changes.
- **The Project Map of top-level folder cards** linked when two episodes edited both is
  replaced by a code-flow map: nodes are folders, modules and files; arrows are imports,
  directed and laid out from the entry point; the live agent position, its path, failed checks
  and decisions sit on the nodes. The old lines did not mean flow, and the map was at the bottom
  of the side bar; now it is the first view of the container and in the session window.
- **The Decisions tree** stays, below the Map, Sessions, Approvals and Changes; assumptions are
  also confirmed where they appear (timeline step, map node, Impact).
- **CodeLens "Show diff"** gains Why and Revert this edit, and follow mode adds live highlights.
- **The first-run notification** becomes a first-run screen that connects agents and starts a
  task; the status bar gains running, approvals, risk, follow and remote items.

## Open questions for the contract

1. **Episode and session.** v1 defines an episode as one agent session. These screens treat an
   episode as the work of one prompt or message inside a session (Changes has both scopes).
   The contract must pick one and say how a mid-turn message (Claude Code takes it into the
   running turn) is counted.
2. **Pause.** Codex has `turn/interrupt`; Claude Code's stdin `interrupt` control request was not
   reached in the recording. Pause is drawn as "stop after the current tool call and hold until
   you send a message". Define it per agent, and what Resume sends.
3. **Always allow.** Scope (command prefix, path, agent, workspace), where the rule lives (LEMON
   versus the agent's own settings: Codex `acceptForSession` or an execpolicy amendment, Claude
   Code permissions), and how a rule is listed and removed (start screen, Approval rules).
4. **Deny with a reason.** Claude Code's approval tool returns a deny message; Codex `decline`
   has none. Is the composer text sent as a steer message after a Codex decline?
5. **Approvals with no window open.** Does the agent wait, for how long, and does LEMON fall
   back to the agent's own prompt? What does the notification do when VS Code is closed?
6. **Follow mode.** Preview tab in the active group or a side column; what "the person is
   typing" means (a keystroke in the last N seconds); one followed agent or several.
7. **Modules per language.** What a module is in TS/JS (folder, `index` file, package), Python
   (package), Rust (`mod`, crate) and Go (package); how tests are placed (drawn as a lane, edges
   shown only for the selected node); and that dynamic imports are not found.
8. **Large repositories.** The cluster rule drawn here: a folder above 40 files is one cluster,
   at most 24 clusters, the rest join "smaller folders", clusters open where an agent works or a
   check failed, generated folders are not drawn. Confirm the numbers and the exclusion list.
9. **Impact at symbol level.** Needs calls, not only imports. Which languages get symbols in the
   beta, and is "commands people type" (routes of the CLI entry) in scope or only entry files?
10. **Revert edge cases.** Reverting only one episode's lines in a file a person also changed;
    reverting while the agent still runs in the same folder (pause first?); reverting a Run after
    it was applied; whether a revert is itself revertible (drawn as yes).
11. **Run in the extension.** `docs/runtime.md` Runs carry Blueprint proposals; code worktree
    Runs need their own states (retry limit, agent-assisted merge as a new attempt, Recheck as a
    successor Run from the new base). Who may resolve a conflict, and is the merged tree tested by
    the same command as each worktree?
12. **Cost.** Source and update of API prices; how subscription versus API key is detected per
    agent (Claude Code `apiKeySource`, Codex auth mode, Cursor); what to show when an agent
    reports no tokens.
13. **Risk thresholds.** Mass delete at 20 files; the network command list; secret file
    patterns (`.env*`, keys); whether a risk only warns or also forces an approval.
14. **Remote.** Approving on `desktop` from the laptop, the uncertain-write banner after a drop,
    the clock offset note and missed-event catch-up are drawn from `docs/remote.md`. Which side
    analyzes the map for a desktop session (drawn: desktop's checkout)?
15. **Attribution confidence.** The scale drawn is Exact, Likely with a percentage, By command,
    Unknown, and Unattributed for changes with no matching event. Define it.
16. **Keys.** Alt+letter bindings can collide with menu mnemonics on Linux and Windows when the
    menu bar has focus. Bind them as VS Code keybindings with a `when` on the active LEMON
    webview, and let people change them. Ctrl+Alt+L opens LEMON from anywhere.
17. **Window.** Move-to-new-window and restore after restart (a webview serializer) for the
    session window; the side bar Map's height; whether the session window can host the full
    map as a tab of its own.
18. **Icons.** The screens draw line icons in the spirit of codicons. Native views can use
    `ThemeIcon`; webviews need the codicon font, which is a new dependency for the coordinator
    to decide.

## Limits of the mockups

The workbench chrome is drawn plainly, not copied. The side bar is collapsed in every screen but
h, as people do to give an editor tab the width (Ctrl+B); h shows the LEMON container itself. Editor code is shown in the editor foreground
because token colors are not CSS variables. Times, numbers, model names and commands are made
up. Focus rings that a still image cannot show from a real keypress are drawn where keyboard
focus would be.
