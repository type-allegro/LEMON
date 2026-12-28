# LEMON desktop app: contract 1

2026-12-25. This file decides what the LEMON desktop app does. Its development name is **lemonade**: the name of the repository, the programs and the data folder. The name on screen is **LEMON**.

- `docs/extension.md` is the contract of the engine (the host). Its section numbers stay as they are because the source names them. Where this file and that one differ, this file holds for this repository.
- `docs/design/app/` holds the approved screens. They decide how something looks; this file decides what it does.
- `docs/architecture.md`, decision 008, says why the app exists beside the VS Code extension.

Nothing in this file is optional, and nothing in it is planned for a later version. What the app does not have is listed in section 0.4, by decision of the person who owns the product.

## 0. What it is

### 0.1 In one paragraph

A person works with Claude Code or Codex in a terminal and types `/lemon app` (`$lemon app` in Codex). A window opens. It shows the plan and the progress of that conversation live, receives the requests and questions of the agent, and takes the person's answers back to the agent. One app has two modes. **Lite** has the plan map and the requests and nothing else. **Pro** is a workbench: file tree, code map, changes, decisions, timeline.

### 0.2 Words

| Word                | Meaning                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| person              | the one who sits at this computer                                                                                          |
| agent               | Claude Code, Codex or Cursor                                                                                               |
| conversation        | one session of an agent, known by the agent's own session ID                                                               |
| called conversation | a conversation in which the person typed `/lemon app` (or `$lemon app`). Only these are followed                           |
| project             | the folder a called conversation works in (section 6.1). It is the engine's workspace                                      |
| plan                | the way to finish the work of a project, as steps. One per project (section 8)                                             |
| request             | something an agent waits for: a permission, a question, an approval of a plan, an application of a copy to the main folder |
| card                | a request as the window shows it                                                                                           |
| host                | `lemonade-host serve`, the one background program that owns all state                                                      |
| hook                | `lemonade-host hook`, the short-lived program an agent starts at an event                                                  |
| window              | the Electron program. There is at most one, with one window                                                                |
| `<root>`            | the data folder (section 2.2)                                                                                              |

### 0.3 Where each acceptance item is specified

| Item                               | Sections                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------- |
| S01 contract and design            | this file, 21, 22; `docs/architecture.md` 008; `docs/design/app/README.md` |
| S02 calling from Claude Code       | 5.1–5.8, 5.11, 6.2                                                         |
| S03 calling from Codex             | 5.1–5.8, 4.5                                                               |
| S04 going on and ending            | 5.9, 5.10, 6.6                                                             |
| S05 allow and deny, Claude Code    | 7.1–7.5, 7.8–7.10                                                          |
| S06 allow and deny, Codex          | 7.1, 7.2, 7.6, 7.8, 7.9                                                    |
| S07 Cursor                         | 4.6, 5.1, 6.5, 7.7                                                         |
| S08 the agent is never blocked     | 3.2, 7.2, 7.11, 17                                                         |
| S09 plan data                      | 8                                                                          |
| S10 Lite map                       | 11.1–11.6                                                                  |
| S11 Lite requests                  | 11.7, 10.5                                                                 |
| S12 live                           | 6.3, 17                                                                    |
| S13 Pro workbench                  | 12.1–12.6                                                                  |
| S14 Pro records and undo           | 12.7–12.9                                                                  |
| S15 starting work in Pro           | 12.10                                                                      |
| S16 screens the drafts do not have | 14                                                                         |
| S17 first setup                    | 13, 4                                                                      |
| S18 screen quality                 | 15                                                                         |
| S19 stability                      | 3, 16                                                                      |
| S20 speed                          | 17                                                                         |
| S21 packages                       | 18                                                                         |
| S22 the agents' desktop apps       | 19                                                                         |
| S23 apart from the extension       | 2, 22                                                                      |
| S24 demonstration and report       | 20.4                                                                       |
| S25 audit and full check           | 20                                                                         |

### 0.4 What the app does not have

Editing steps on the map by hand and a practice project are held back by the owner; they are not built and not asked about. Opening VS Code with `/lemon vscode`, viewing sessions of another computer, automatic updates, code signing and a PDF report are not part of this app.

## 1. Parts

```text
 agent (terminal)                          this computer only
 ├─ hook        lemonade-host hook …  ──┐
 ├─ MCP server  lemonade-host mcp     ──┤  local socket or pipe, JSON lines
 ├─ command     lemonade plan …       ──┼──►  host: lemonade-host serve  ──►  <root> (SQLite, files)
 └─ transcript file  ◄── read by ───────┘            ▲
                                                     │
                       window: Electron main ◄───────┘
                               └─ renderer (Lite, Pro, setup)
```

| Process    | Started by                                                     | Ends                                                                           |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| window     | the person (app list, command) or a hook when the person calls | when its window is closed                                                      |
| host       | the window                                                     | by itself when no window is attached and no work started in the app runs (3.2) |
| hook       | the agent, at an event                                         | at once, except a permission hook that waits for the person (7.2)              |
| MCP server | the agent, with the conversation                               | with the conversation                                                          |

The renderer has no Node and no shell. The window's main process asks the host through a fixed list of methods; the host checks project, path and operation of every request again. Opening a project runs no code of it and calls no model.

## 2. Names on this computer, and the extension beside it

The published VS Code extension (v0.2.0-beta.0) and this app are two programs. Both can be installed, connected and running at the same time. They share no process, no data and no settings entry; they share one file (2.4).

### 2.1 Names

| What                     | Extension, cannot be changed                                 | App                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| words of the person      | `/lemon vscode`                                              | `/lemon app`                                                                                                                             |
| data folder `<root>`     | `~/.local/share/lemon-vscode`, `%LOCALAPPDATA%\lemon-vscode` | section 2.2                                                                                                                              |
| programs                 | `lemon-host`, `lemon`                                        | `lemonade-host`, `lemonade` (the command), `lemonade-app` (the window)                                                                   |
| MCP server               | `lemon`                                                      | `lemonade`                                                                                                                               |
| hook command             | `… record --root … --source …`                               | `lemonade-host hook <agent>`; never the words `record --root` or `--source`                                                              |
| Cursor rule              | `.cursor/rules/lemon.mdc`                                    | `.cursor/rules/lemonade.mdc`                                                                                                             |
| marks in `AGENTS.md`     | `<!-- LEMON start -->`                                       | `<!-- lemonade start -->`                                                                                                                |
| copies and reverts       | branch `lemon/run-*`, `.lemon-run-*`, `.*.lemon-revert-*`    | `lemonade/<words>-<agent>` (12.10), `.lemonade-run-*`, `.*.lemonade-revert-*`                                                            |
| environment              | `LEMON_ROOT` and others                                      | `LEMONADE_*`. `LEMON_ROOT`, which the extension puts into VS Code terminals, is never read. Test-only `LEMON_*` names of the engine stay |
| OTLP port                | 4318, else 4319–4327                                         | 4338, else 4339–4347                                                                                                                     |
| window identity          | none                                                         | `lemonade` (application ID, `StartupWMClass`, single-instance lock)                                                                      |
| protocol pipe on Windows | `\\.\pipe\lemon-…` of its root                               | `\\.\pipe\lemonade-…` of its root                                                                                                        |

### 2.2 The data folder

`<root>` is `$XDG_DATA_HOME/lemonade` or `~/.local/share/lemonade` on Linux, `%LOCALAPPDATA%\lemonade` on Windows and `~/Library/Application Support/lemonade` on macOS. `LEMONADE_ROOT` names another folder, for tests. Two folders are two LEMONs with a window and records of their own, but the settings of the agents and the notifications of Windows name one program: the agents call the LEMON that was connected last. A program that stands in `<root>/bin` takes the folder above `bin` as its root and needs no argument.

```text
<root>/
  bin/            lemonade-host, lemonade, version
  app.json        where the window's program is (5.6)
  calls/          one file per called conversation, and calls/live/ (5.3)
  connect/        what Connect changed in settings files (4.3)
  app/            the window's own files: settings.json, window.json, Chromium's files
  logs/           what went wrong (16.4): window.log, host.log
  …               the engine's files as docs/extension.md section 2.2 names them
```

Everything the app keeps is in `<root>`. Removing this one folder removes all of it.

### 2.3 What the extension does to shared settings files

Checked in the published extension's code and with it (section 21, E12):

- In `~/.codex/hooks.json` and `~/.cursor/hooks.json` it treats every command that contains `record --root` and `--source codex` (or `cursor`) as its own and removes it. In Claude Code's settings it does so for a program named `lemon-host` with `record` and `claude-code` in its arguments. The app's entries match none of these.
- In every other settings file it changes its own entries only.
- It restores a file byte for byte only when nobody changed the file after Connect. When both programs connect and disconnect in turn, an empty group can stay. The other program's entries always stay.

The app follows the same rule towards the extension: it recognises only commands whose program is `lemonade-host` and whose first argument is `hook`.

### 2.4 The one shared file: `skills/lemon/SKILL.md`

`/lemon` and `$lemon` exist because of this file (one for Claude Code, one for Codex, one for Cursor). Both programs use the same path because the word is the same.

1. No file: the app writes its own text (5.5). A file that exists is left alone, whoever wrote it. The window opens through the hook, so `/lemon app` works with the extension's text too.
2. The extension replaces the file as a whole when it connects, and on disconnect puts back what was there or deletes the file. So the app looks at each start, and the hook looks at each start of a conversation (`SessionStart`), whether the file is there. When it is missing and the app is connected, it is written again; Claude Code is told with `reloadSkills`. The settings of the agent say whether it is, by the program of the hook in them (4.1), and not that the hook runs: an agent goes on with the hooks it read at its start, also after somebody disconnected.
3. Disconnecting the app deletes the file only when it equals a text of the app byte for byte.
4. One order cannot be made clean: app connects, extension connects, app disconnects, extension disconnects. The extension then puts the app's text back. The app's text therefore reads correctly also where the app is gone (5.5).
5. `skills/lemon/agents/openai.yaml` is never written: it would keep Codex from reading the extension's skill too.

### 2.5 Both connected

The agent sees two MCP servers, `lemon` and `lemonade`, and may report to both. A request of a conversation in Codex's shared daemon can appear in both programs; the first answer counts, and the other card closes. Neither program sees the other's records.

## 3. The host

### 3.1 Starting

The window installs the host and the command into `<root>/bin` (a temporary name, then a rename) and starts `lemonade-host serve --window on` detached, without inherited files or pipes (on Windows through `lemonade-host start`). It connects to the local socket; when a host answers already, that host is used. The lock file of the engine (`docs/extension.md` section 2.3) keeps a second host out.

A started host that ended counts as a failure 1 s after its start, one that says nothing after 20 s. After five failures within a minute the window shows 14.1 and starts none by itself; `Start again` begins the count anew. The host runs without streams, so what it says as it ends reaches nobody: the window then asks the same program with `lemonade-host why --root <root>`, which goes through the steps of the start and answers where they end, in one sentence for 14.1. No `lemonade` command starts a host in the app's data folder: the host belongs to the window and to work that was started in it.

The host resolves symbolic links of a socket path before it connects to a socket of somebody else: Codex's daemon socket is a link whose target can be short while the path itself is longer than the limit of the system.

### 3.2 Lifetime

- A window is **attached** while the connection that called `app.attach` is open and beats at least every 3 s (it sends one beat per second). A window that hangs is not attached.
- When the window detaches, for whatever reason, the host lets every waiting permission hook go without an answer. This takes less than 1 s.
- A host started with `--window on` ends itself when no window has been attached for 10 s and no work that was started in the app runs (12.10). While such work runs it stays, keeps its requests and shows them when a window comes back.
- **What runs** (`running` of `AppState`): a Run while it is running, pausing, applying or cancelling, or while one of its agents works on after another one failed, and a session without a Run while it starts, works, waits for an answer, pauses or stops. What is idle, paused, blocked, verified or ended does not run: the host ends beside it, and closing the window asks nothing. The end of the host, the question at closing and `app.stop` read this one number.
- Called conversations are read again from the place where reading stopped when the next host starts. Nothing they did in between is lost or stored twice (16.1).
- There is no autostart, no tray icon and no background service.
- `visible` of the lease is true until the window was shown for the first time and while it is hidden and shown again to come forward (5.7), so a request of that moment is not sent back.

### 3.3 Versions

`<root>/bin/version` holds the version of the installed host. Two builds can have one version, so a build is told by the size of its program's file and the time of it to the millisecond. An installed program has the time of the file it was copied from. `hello` answers the version, the contract number `app: 1` and `build`, that of the file the host itself was started from.

| Situation                                              | What happens                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| no host, or an older one, installed                    | the window installs its own                                                                                         |
| an older host runs and no work started in the app runs | the window asks it to stop, installs its own, starts it                                                             |
| an older host runs work started in the app             | the window uses it when the contract number is equal and replaces it when the work is over; otherwise it shows 14.3 |
| a newer host is installed or runs                      | the window never replaces it. It uses it when the contract number is equal; otherwise it shows 14.3                 |

An older host is gone when nobody listens on its socket any more or when another host answers there: one that says nothing still holds the data folder. One that was asked to stop and is still there after 12 s is not installed over: the window shows 14.3, which stays until it is gone, and asks it again every 5 s. Another build of the window's own version counts as an older host, also one from before builds were told apart, whose `hello` has no `build`. One that cannot read its own file answers `null` and does not. A host that says nothing when the window looks for it may be at work: nothing is installed over it and none is started beside it. It is decided about when it answers, and once it is gone the window installs and starts its own. When it says nothing for 25 s the window shows 14.1, which says that a background program of LEMON has the data folder and names its process.

Windows does not write over a program that runs: it gets another name (`lemonade-host.exe.<12 hex digits>.old`), under which the tools of an open conversation and a hook that waits run on, and the next window deletes it. Two windows that install at the same moment leave one program. A program that can be neither replaced nor renamed is used on as long as it speaks the window's contract number, and the next window tries again; with another number the window says that it could not install its program (14.1).

Versions are compared by semantic version order. An older host with another contract number and work of its own is asked every 5 s and replaced when that work is over. What agents report while a host is replaced waits in the engine's spool; no hook of theirs waits for an answer then, because those went with the window before (3.2), and a request of `set_plan` waits on at the next host (7.2).

A store that a newer LEMON has written is opened by no older one: the host looks at its number before anything else and does not start, with or without a window, and the window shows 14.3 as for a newer host, with the folder. Nothing in that folder is changed.

## 4. Connecting the agents

Connect is the code of the extension's `connect/` moved to `desktop/connect/`, changed as this section says. It runs in the window's main process, without a workspace, and from the command line for the uninstaller (18.4).

### 4.1 What is written

Only the files of this table change, and the screen lists each of them before anything is written.

| Agent       | File                                                              | Entry                                                                                                                               |
| ----------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `<claude>/settings.json`                                          | hooks (4.4); `permissions.allow` gains `mcp__lemonade`                                                                              |
|             | `.claude.json`                                                    | top-level `mcpServers.lemonade`                                                                                                     |
|             | `<claude>/skills/lemon/SKILL.md`                                  | the skill, under the rules of 2.4                                                                                                   |
| Codex       | `<codex>/hooks.json`                                              | hooks (4.5), always the last group of an event                                                                                      |
|             | `<codex>/config.toml`                                             | table `mcp_servers.lemonade` with `tool_timeout_sec = 86400`, `startup_timeout_sec = 10`, `default_tools_approval_mode = "approve"` |
|             | `<codex>/skills/lemon/SKILL.md`                                   | the skill, under the rules of 2.4                                                                                                   |
| Cursor      | `~/.cursor/hooks.json`                                            | hooks (4.6)                                                                                                                         |
|             | `~/.cursor/mcp.json`                                              | `mcpServers.lemonade`                                                                                                               |
|             | `~/.cursor/cli-config.json`                                       | `permissions.allow` gains `Mcp(lemonade:*)`                                                                                         |
|             | `~/.cursor/skills/lemon/SKILL.md`                                 | the skill, under the rules of 2.4                                                                                                   |
|             | `.cursor/rules/lemonade.mdc` and `.git/info/exclude` of a project | not by Connect: when a Cursor conversation of that project calls LEMON (4.6)                                                        |

`<claude>` is `$CLAUDE_CONFIG_DIR` or `~/.claude`; `.claude.json` is in `$CLAUDE_CONFIG_DIR` when that is set, else in the home folder. `<codex>` is `$CODEX_HOME` or `~/.codex`. Cursor's folder cannot be moved: `CURSOR_CONFIG_DIR` does not move hooks and skills (E9). The server is registered as `<root>/bin/lemonade-host mcp`, without the data folder: like the hook the program finds it by its own place (2.2).

The permission entries concern LEMON's own reporting tools only. Without them an agent in the mode `dontAsk` could not report its plan, and Codex would ask the person about each report.

### 4.2 Which settings folders

A person can run an agent with a settings folder of its own. The app looks for folders in this order and keeps each one that exists, once by its real path:

1. the default folder;
2. `CLAUDE_CONFIG_DIR` or `CODEX_HOME` in the window's own environment;
3. the same variables of the login shell (`$SHELL -lic`, at most 2 s, variable names and these two values only);
4. the same variables of running `claude` and `codex` processes of this user (Linux: `/proc/<pid>/environ`; macOS and Windows: not readable, left out);
5. folders a hook of a called conversation named.

The setup and the settings page list the files of every folder found. Connect writes into all of them, and makes the default folder for an agent that is installed and has none. A folder that turns up after Connect is offered on the settings page and, when a conversation there cannot be followed, in the window.

### 4.3 Writing and restoring

- Each file is read, changed in memory and written with a temporary name and a rename, in the format it has. JSON with comments keeps its comments. A file that cannot be parsed is not touched, and the screen names it.
- Before the first change the bytes of the file go to `<root>/connect/<agent>/<16 hex>.json` with the entries the app added.
- Disconnect puts these bytes back when the file still equals what Connect wrote. Otherwise it removes the app's entries only and keeps everything else. A file the app created is deleted when nothing else is in it.
- `.claude.json` is written by running conversations at any time. It is never restored as a whole while a Claude Code runs: the app's entry is spliced out.
- Connect twice changes nothing the second time. An entry of an older app version is replaced in place, a new group goes to the end of its list, and one that this version no longer uses is removed.
- Each file stands for itself. It is read again before it is replaced; after five changes by somebody else in between it is reported as busy, and the others are written.
- At each start the app looks at the files it wrote (at most 50 ms): what an older version wrote is renewed. What the person changed or removed stays so until the next Connect.

### 4.4 Claude Code hooks

All hooks are in exec form (`"command"` and `"args"`), which runs no shell. This also works on Windows without Git Bash and with spaces in the path.

| Event                 | Matcher | Timeout | Why                                                                |
| --------------------- | ------- | ------- | ------------------------------------------------------------------ |
| `UserPromptExpansion` | `lemon` | 10      | the call (5.2)                                                     |
| `PermissionRequest`   | none    | 86400   | requests (7)                                                       |
| `SessionStart`        | none    | 10      | the guide again after `compact` and `resume`, the skill file (2.4) |
| `SessionEnd`          | none    | 5       | the end of a called conversation                                   |

There is no hook per tool call and none at the end of a turn: the transcript tells both (6.3). No matcher names `ExitPlanMode`, because that would turn off the plan sidebar of Claude Code for every conversation.

### 4.5 Codex hooks and their trust

`UserPromptSubmit` (10 s), `PermissionRequest` (600 s, status line `Waiting for your answer in the LEMON window`), `SessionStart` (10 s), `SessionEnd` (3 s). The command is `"<root>/bin/lemonade-host" hook codex`.

Codex runs a hook only after the person trusted it once, by the place of the hook in the file (`<file>:<event>:<group>:<index>`). The app adds its group last, so an entry behind it changes nothing and an entry in front of it changes the place only when somebody removes it (E12).

- Codex keeps the trust in `config.toml` as `[hooks.state."<path of hooks.json>:<event in snake case>:<group>:<index>"]` with `trusted_hash = "sha256:<hex>"`. The hash is the SHA-256 of the canonical JSON (keys sorted, no spaces, UTF-8) of `{ "event_name", "hooks": [{ "async": false, "command", "statusMessage", "timeout", "type": "command" }], "matcher" }` with that one hook in `hooks`; `event_name` is in snake case, `timeout` is 600 when the file names none, `statusMessage` and `matcher` are there only when the file has them (E12).
- The app forms the hash of each of its own entries. An equal record is trust; no record, or another one, means that the trust is needed. A Codex call whose hook ran (`by` in the call file, 5.3) after `hooks.json` was last written is trust as well, whatever the record says, so another way to form the hash in a later Codex shows no false notice. When `config.toml` cannot be read, the trust is unknown and nothing is said, also when it was needed before. With several folders the worst answer counts.
- The app reads this at each start, after Connect, when a conversation called and when the window gets the focus; while the window says that the trust is needed, it reads the record alone every 2 s, because the person gives the trust in Codex beside the window. While a hook of the app is not trusted, the window says so with what to do: start Codex, choose "Trust all" in its question, or type `/hooks`. The notice goes away by itself when the trust is there, and can be closed by who works with another agent; Settings go on saying it.
- The app never writes the trust. Disconnect takes out the records of the app's own hooks, which it knows by their hash, also those an earlier version wrote; every other record stays. After the next Connect Codex asks again.

### 4.6 Cursor

- Hooks: the events of `docs/extension.md` section 4.6, each as `"<root>/bin/lemonade-host" hook cursor` (on Windows with `& ` in front, because Cursor runs them through PowerShell). `beforeShellExecution` and `beforeMCPExecution` carry the answer (7.7).
- The skill gives `/lemon` in Cursor's menu, and its text reaches the agent when the person types it.
- Cursor has no hook that adds text to a prompt. So the first call in a project writes `.cursor/rules/lemonade.mdc` with the guide (5.4) and one line in `.git/info/exclude`, so that `git status` stays clean. The hook notes both in `<root>/connect/cursor/rules/<16 hex of the SHA-256 of the file's path>.json` as `{ path, sha256, exclude, line, was? }`: the rule file, the SHA-256 of the text it wrote, the exclude file or null, the line, and what a line taken out does not bring back: `was` is `missing` when there was no exclude file and `open` when its last line had no end. The window lists both files under the agent in the settings. Disconnect reads these notes and removes both in every project; a rule file that no longer has the SHA-256 of its note was changed by somebody and stays, and the screen names it. The line about it goes all the same, so git shows the file that is theirs now. A project that was moved takes its note along with the first call at its new place; one that cannot be written gets no note. A project without git gets the rule file only, a worktree uses the exclude file of its main checkout, and in a window with several folders the rule goes into the first.
- An open Cursor window can need a reload before it runs new hooks. The settings page says so under Cursor until a call came through its hook.

### 4.7 Sign-in

The setup and the settings page show for each agent: installed or not with its version, signed in or not. The app asks the agent's own command (`claude auth status`, `codex login status`, `cursor-agent status`), never reads a credential file and stores no key. An agent that does not answer within 5 s is shown without a version and with a sign-in that is not known; "signed out" is shown only when an agent says so and none of its folders is signed in. `Sign in` opens the agent's own sign-in in a terminal window.

## 5. Calling

### 5.1 The words

| Typed                               | In                                                       | What happens                                                                                                                            |
| ----------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `/lemon app`                        | Claude Code terminal, Code tab of the Claude desktop app | the window opens or comes forward and shows this conversation                                                                           |
| `/lemon app <task>`                 | the same                                                 | as above, and the agent starts the task                                                                                                 |
| `$lemon app`, `$lemon app <task>`   | Codex terminal, Codex in the ChatGPT desktop app         | the same. `$lemon` may stand anywhere in the prompt as a word of its own, also in the link form `[$lemon](…)`; the word after it counts |
| `/lemon app`, `/lemon app <task>`   | Cursor and cursor-agent                                  | the same                                                                                                                                |
| `/lemon` or `$lemon` alone          | any                                                      | opens the window when the skill file is a text of the app. With the extension's text in place the app does nothing                      |
| `/lemon vscode …`                   | any                                                      | the app does nothing. When the skill file is the app's, its text makes the agent say in one line that the extension is not connected    |
| another word                        | any                                                      | the app does nothing                                                                                                                    |
| the agent reads the skill by itself | any                                                      | nothing: no hook of a call runs                                                                                                         |

The word `app` is compared without regard to case. Nothing but these words, `lemonade open` (5.10) and the person's own start of the app opens a window.

### 5.2 What the hook does

`UserPromptExpansion` of Claude Code (`command_name` `lemon`, first word of `command_args`), `UserPromptSubmit` of Codex and `beforeSubmitPrompt` of Cursor (`prompt`):

1. Write the call file (5.3). From now on this conversation is a called one, whatever happens next.
2. Ask the running host (`call.open`): 150 ms to be heard, 500 ms to answer. The host starts reading the transcript and tells the window, which shows the project and the conversation and comes forward (5.7).
3. When no host answers, or no window is attached, start the app with this call (5.6). Do not wait for it.
4. In Claude Code, wait until the conversation's MCP server has switched its tools on, 500 ms at most (8.6). A conversation that was open before Connect has no such server; the text then names the command instead.
5. Print the text for the agent (5.4) and end. The hook takes at most 1 s with a window open and 0.5 s without one.

Two quick calls, or a call while the app starts, lead to one host and one window: the window's program holds the single-instance lock and hands its arguments to the first one.

- Input that is not whole within 1 s or larger than 8 MB ends the hook without an answer.
- The word of a call is ended by white space only: `/lemon app.` is another word.
- The hook tells a host that says `hello` and does not answer `call.open` in time as no host at all.
- The hook writes the skill file again when it is missing, whole and never over another one.
- The hook gives up its waiting after 950 ms with a window open and after 450 ms without one, so its whole time stays below the limits of 5.

### 5.3 The call file

`<root>/calls/<agent>/<conversation>.json`, written with a temporary name and a rename:

```json
{
  "v": 1,
  "agent": "claude-code",
  "conversation": "…",
  "cwd": "…",
  "transcript": "…",
  "config": "…",
  "process": { "pid": 1, "start": 1 },
  "called": 1766610000000,
  "times": 1,
  "by": "hook"
}
```

- The file is the mark of a called conversation. Every other hook of the app looks for it with one `stat` and ends at once when it is missing. It stores and answers nothing then.
- It stays when the conversation ends, so a conversation that is resumed goes on without another call. It is removed when the person empties the project's records or removes the conversation from the window, and 90 days after its last use.
- `config` is the settings folder the hook saw (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`).
- `by` says what wrote the last call: `hook`, or `command` for `lemonade open` (5.10).
- `<root>/calls/live/<pid>-<start>.json` names the called conversation an agent process is in now. The MCP server of that process reads it (8.6). `SessionStart` and `SessionEnd` keep it true across `/clear` and `/resume`.

### 5.4 The text for the agent

The hook prints it as `additionalContext`, at most 10,000 characters, for Codex 10,000 bytes (it takes about 2,500 tokens and cuts out the middle of a longer text): one line on what happened, the guide, and the current plan when the host gave it in time. The guide is `texts/guide.md` in the source and part of the host program, and one test holds its length and its rules. It states facts, because agents take hook text as information. It asks for a `start` in front of the first tool call of each step: an agent that writes the files of several steps one after the other otherwise reports them all when the turn ends, and the map stands still until then. Claude Code has put its list of tools together before the call switches these on (8.5), so its text names how `ToolSearch` loads them. Where the tools are missing, or it cannot be told whether they are there, it names the command of 8.5 and holds the JSON of a plan and of a report, because such an agent has no schema to read. For Codex the tools count as there, because the settings that brought the hook brought them as well: it reads their full names (`mcp__lemonade__get_plan`), and the command after them without its JSON, as the way that is left where they are missing. An agent that has both in front of it takes the command, which the sandbox of Codex keeps from LEMON (8.5). A call that came by `lemonade open` proves no hook, so its text holds the JSON for Codex too. Cursor takes no text from a hook: its rule (4.6) holds the guide, and because a rule stands for every conversation of its folder it can name no conversation and so no command. It says:

- the window is open for this conversation, what it shows, and that the person answers requests, questions and plans there as well as in the terminal; text that arrives with an answer from the LEMON window was typed by the person;
- the map is drawn only from what the agent reports; `get_plan` first; an existing plan is joined, not replaced;
- a plan covers the way to the finished result the person asked for, not only the next task; a specification or a plan file that exists is read and reported as steps;
- the person reads the plan in the window: when they want to see it first, or to say whether it may start, it goes there with `ask`, and not into the conversation as a list with a question behind it;
- step names are features in the person's language, short, without file names; sizes 1 to 5; what comes before what;
- progress is reported when something changes: a step starts, what is being done now in one line, tasks inside it, a step is done;
- steps that are added, split, dropped or resized come with the reason in one line;
- `ask_decision` for a choice of the person, `note_assumption` for something assumed;
- a task written after `app` starts now.

The same text comes again when a called conversation was compacted or resumed (`SessionStart` with `compact` or `resume`) while a window is open.

When the window cannot open, the text is one line and the conversation goes on:

| Case                                                                 | Text for the agent                                                                                                          |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| the program is not where `app.json` says                             | `The LEMON app is not installed any more, so no window opened. The person can install it again. The task goes on as usual.` |
| no screen (SSH without a display, no `DISPLAY` or `WAYLAND_DISPLAY`) | `This session has no screen, so the LEMON window cannot open here. The task goes on as usual.`                              |
| the program did not start                                            | `The LEMON window could not be started: <reason>. The task goes on as usual.`                                               |

### 5.5 The text of the skill

One text for Claude Code and Codex (`texts/skill.md`, below), one for Cursor (`texts/skill-cursor.md`) with the guide in the place of `{guide}`, because Cursor's hooks cannot add text. The Cursor rule of 4.6 is `texts/rule-cursor.mdc`, filled the same way. The bytes of `texts/guide.md` take the place of `{guide}` and nothing is trimmed or added, so the text is the same whoever writes it: Connect, or the hook that writes a missing file again. `disable-model-invocation: true` keeps Claude Code from offering it to the agent, so a conversation without a call pays nothing for it; the call still reaches the hook (section 21, P2).

```markdown
---
name: lemon
description: Opens the LEMON window for this conversation. Only the person types it, as /lemon app or $lemon app.
argument-hint: app
disable-model-invocation: true
---

The person typed a LEMON command. The word after it says what it is for.

- `app` opens the LEMON window. LEMON opens it by itself, before you read this, and says how that went in a text of its own in this conversation, such as "The LEMON window is open and shows this conversation". There is nothing left to open or to check: go on with what the person wrote after `app`. When nothing follows, say in one line that the window is open.
- Only when this conversation holds no text from LEMON beside this file is the app not installed or not connected here. In Codex its hooks may also wait for the person, who trusts them with `/hooks`. Say that in one line, then do what the person wrote.
- `vscode` belongs to the LEMON extension for VS Code, which is not connected here. Say that in one line, then do what the person wrote.
- With no word, or another one, say that `/lemon app` opens the window.
```

### 5.6 Starting the app from a hook

At each start the window writes `<root>/app.json`: `{ "v": 1, "program", "args", "version", "at" }`. The hook starts that program detached, in the home folder, with the call's conversation and the time when the person called as an argument (`--call <agent>/<conversation>@<milliseconds>`) and no inherited files.

An agent passes its whole environment to its hooks, and some of it breaks an Electron program (E2). So the hook removes: `ELECTRON_*`, `NODE_*`, `npm_*`, `VSCODE_*`, `CURSOR_*`, `CLAUDE*`, `CODEX*`, `ORCA*`, `LEMON_*`, `AI_AGENT`, `APPIMAGE`, `APPDIR`, `SNAP*`, `LD_LIBRARY_PATH`, `LD_PRELOAD`, `GIT_ASKPASS`, `GIT_EDITOR`, `GIT_TERMINAL_PROMPT`, `XDG_ACTIVATION_TOKEN`, `DESKTOP_STARTUP_ID`. `LEMONADE_*` stays. Tokens of the agent never reach the window's process.

`app.json` names the program as it can be started again: the installed launcher, or for a checkout Electron with the folder, and without Chromium's sandbox (decision 005) the way that needs none. `--version`, `--disconnect` and `--quit` do not write it. A window of an older version leaves it as it is while the program of the newer one that it names is still there, and renews nothing in the files of the agents (4.3): the calls go on to the newer LEMON, and the older window only says what 14.3 says. `--disconnect` prints one line for each file that still has entries of the app and nothing when all are gone; `--quit` ends with 1 when the window is still there after 10 s.

### 5.7 Coming forward

The window comes forward when the person calls, when they click a notification of LEMON, and when they start the app again. It never does so for a request.

| System                           | How (measured in E1)                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GNOME and other Wayland desktops | the compositor ignores `focus()`, `show()` and `moveTop()` of a running window. `hide()`, 30 ms, `show()` brings it forward with the focus on the active workspace; a maximized window stays maximized, a minimized one is restored first. The compositor chooses the place |
| X11                              | `show()` and `focus()`                                                                                                                                                                                                                                                      |
| Windows                          | restored when it is minimized, for a moment on top of the others, then `lemonade-host front --window <handle>` (below); when the system refuses, the taskbar button flashes                                                                                                 |
| macOS                            | `app.focus({ steal: true })`                                                                                                                                                                                                                                                |

When the window does not have the focus 600 ms after it was asked for, a system notification says that LEMON is open for the conversation; a click on it brings the window forward. A window that has the focus already is not hidden and shown.

Windows gives the foreground only to a few programs, and Electron does not hear of a refusal: `focus()` of a refused window makes `isFocused()` true (E1). So the window asks the host program it came with. `front` gives an input that moves nothing, which makes it the program of the last input, asks for the foreground and looks which window is in front, five times within 100 ms. It acts only on a window of the program that started it and ends with 0 when the window is in front, with 1 when it was refused. That answer counts, for the notification and for whether the window has the focus. After a click on a notification the window takes the foreground itself before `front` looks: over the notification centre Windows gives it to the program whose notification was clicked and to none that this program starts.

### 5.8 One window, several conversations and projects

- There is one window. It shows one project. A call shows the project of the calling conversation, also when another one was on screen.
- The menu on the project's name lists every project whose conversations called LEMON, newest call first, with the number of requests that wait in each. Choosing one shows it. `Remove from this list` forgets a project; section 14.4 empties its records.
- Requests of every project arrive in the one place for requests. A card of another project names its project; answering it does not change the project on screen. Beside the name the words of the instruction or the step are cut, and the name itself only where it takes more than 60 % of the line.
- The mode, the size and place of the window and the project on screen are kept for the next start.
- A call is new when its time is after the start of the window. Of several within a second the newest is shown, and the window comes forward once. Conversations that were started in the app do not bring it forward. A window that was started by a call waits until the host knows the conversation. The programs of several hooks start in any order: the time of the calls says which was the last, and one that comes late neither takes the place of a later one nor brings the window forward. After the clock of the computer was set back every call that the window does not know yet is a new one.

### 5.9 When a conversation ends

| What the person does                                                 | What the window shows                                                                                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| closes the agent (`/exit`, closes the terminal, the process is gone) | the map stays. One line: the conversation has ended, and how to go on: `claude --resume <id>` or `codex resume <id>` with a copy button, or call again from a new conversation |
| `/clear` or `/new`                                                   | the map stays. One line: a new conversation began in Claude Code; `/lemon app` connects it                                                                                     |
| `/resume` to another conversation                                    | when that one was called before, it goes on by itself; otherwise the line of `/clear`                                                                                          |
| opens a called conversation again                                    | it goes on without another call                                                                                                                                                |
| calls from a new conversation of the project                         | the new one joins the plan of the project (8.2)                                                                                                                                |

Codex ends a conversation that was left with `/new` or `/clear` a minute later, and one of its shared daemon (7.1) also after `/quit`; until then the window shows it as idle. The daemon ends only a conversation that no client follows. So LEMON follows one there while a turn runs or a request waits, lets it go 2 s after that (`thread/unsubscribe`), and is back as soon as the daemon tells that the next turn began. Requests of a conversation that ended close with it. The end is known from `SessionEnd`, else because the process of the call file is gone (looked at every 5 s). When no host runs, the hook leaves the end in the engine's spool (`docs/extension.md` 4.1), and the next host takes it in. The hook sends the time at which it began, because Cursor does not wait for one hook before it starts the next: the host goes by these times and not by the order of arrival. An end that is older than the last thing the conversation did counts for nothing. Only Claude Code says which conversation follows one that was left.

### 5.10 Without a hook

`"<root>/bin/lemonade" open --session <id> [--agent claude-code|codex|cursor] [--cwd <folder>] [--transcript <file>]` does what the hook does and prints the same text. Without `--agent` the command finds the conversation by its transcript. It exists for agents whose hooks are turned off and for tests. Without `--session` it opens the window. It ends with 1 and the line of 5.4 when no window opened, and with 2 when the arguments make no sense.

### 5.11 How long a call takes

From the Enter key to the first frame of the window that shows the conversation: median at most 1 s when the window is open and at most 5 s when the app is closed, over 10 calls each (17).

## 6. Following a called conversation

### 6.1 Which folder is the project

The folder of the conversation decides (`cwd` of the call): the top of the git checkout that holds it, for a linked worktree the main checkout it belongs to, and without git the folder itself. The home folder is never taken as a checkout: a conversation in a folder below it, where only the home folder has a `.git`, has its own folder as the project. git is not started for this; the host reads `.git`.

A conversation keeps the project of its first call, also when it calls again from another folder or after it was forgotten: its events and requests are kept there. Only when they are gone (`app.empty`, 9.1) does the folder decide anew. The rule makes two conversations of one repository share one project and one plan, also when one of them was started in a subfolder or in a worktree. The name on screen is the folder's name; two projects of the same name show the folder above too.

### 6.2 From the beginning

A call starts the reader of `docs/extension.md` section 11.1 at the first line of the transcript. The window shows the conversation at once and fills in what came before, oldest first, while new lines go on arriving. What was read is kept, so a second call reads nothing twice. What the conversation did before its first call is history (6.4). A later call changes nothing about that, also when LEMON was closed in between. A second call that names another file moves the reader there. A file that is gone is looked for by the ID of its conversation, in its own settings folder first.

### 6.3 What tells what

| Fact                             | Claude Code                                                                    | Codex                                                                  | Cursor               |
| -------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | -------------------- |
| prompt, reply, reasoning, tokens | transcript                                                                     | rollout; the daemon when attached                                      | hooks and transcript |
| a tool call starts               | transcript (`tool_use`, then `call-started` when it is allowed)                | rollout (`custom_tool_call`, `function_call`), before anybody is asked | `preToolUse` hook    |
| a tool call ends                 | transcript (`tool_result`)                                                     | rollout (`item_completed`, else the output of the call)                | `postToolUse` hooks  |
| the text of an edit              | transcript (`toolUseResult`) and 6.4                                           | rollout (`FileChange`) and 6.4                                         | `afterFileEdit`      |
| files a command changed          | the look at the project after the command (`docs/extension.md` 4.8)            | the same                                                               | the same             |
| a request                        | `PermissionRequest` hook                                                       | hook or daemon (7.1)                                                   | `before…` hooks      |
| the end of a turn                | transcript, and Claude Code's record of the session (`docs/extension.md` 11.2) | rollout, daemon                                                        | `stop` hook          |
| the end of the conversation      | `SessionEnd` hook, process gone                                                | the same                                                               | `sessionEnd` hook    |

- The transcripts of called conversations that run are read every 200 ms, of idle ones every second, of ended ones every 60 s for a day. A pass is one `stat` when nothing changed, and one small file of Claude Code more while its agent works.
- One fact is stored once, whichever ways it arrives (`docs/extension.md` 3.3).
- In Claude Code and Codex no hook runs for a tool call.
- Reading stores in slices of 50 ms, each with the place it was read to. That place never passes a line whose meaning waits for the next one.
- `/lemon app <task>` is stored as it was typed. The screens leave out the words of the call at the beginning or the end of an instruction, in the title of the conversation too, and a call without a task reads `Called LEMON`.

### 6.4 Versions of files without a hook per tool

The changes view, the line-by-line history and undo need the text of a file before and after an edit. In the extension a hook captures it. Here the host does, as soon as the reader meets a finished edit of a conversation that runs:

- **after:** the file is read at once. When its text is what the edit left (the new text of the tool's result is in it at the place the patch names), it is stored as an exact version of that edit. When another edit of the same file already followed, the version is rebuilt from the tool's own data.
- **before:** the newest stored version when it fits the patch, else `originalFile` of the tool's result, else the text rebuilt by taking the patch back, else the file in `HEAD`.
- A version that could only be rebuilt says so, and its confidence is the one of `docs/extension.md` section 18.
- An edit that was made before the first call (6.2) keeps its patch and gets no exact version. It can be looked at; undoing it follows the rules for edits without a version.
- An edit is exact when a known text before it and its change give what the file holds, or when nobody wrote the file since. A formatter that changes the file in the same moment makes it `likely`. An edit that is read after a later one of another conversation is put before it.

### 6.5 Cursor

Cursor's transcript has no times and no results, so its facts come from the hooks of 4.6. For an uncalled conversation each of them ends after one `stat`. The work of a called Cursor conversation appears in the map, the changes and the timeline like that of the others. What Cursor does not allow is in 7.7.

The transcript names what the agent did, and the hooks say when it was and how it ended (`docs/extension.md` 11.4). Two things follow from that:

- Cursor also reads files by itself, as before each edit. So a read stands in the timeline as soon as the transcript names it, which is when the calls of that message have ended.
- No hook tells an edit that found no text to replace. The transcript names it, and it stands in the timeline as an edit that failed.

### 6.6 The state of a conversation

`working`, `waiting` (a request of it is open), `idle` (its turn is over), `ended`. `waiting` and `ended` are facts; `working` and `idle` follow the last line of the transcript. The hooks of the app tell the call and what it asks for, so the end of a turn of a called conversation is never left to a hook, as the engine leaves it for sessions whose hooks report their work.

### 6.7 The person's own changes

- While a window shows a project, the host looks at the files of the project at each refresh of its index (17.3). A file that changed while no called conversation had a tool call running is recorded as the person's own edit, with the text before from the newest version or `HEAD`. The inference is marked as one: a program the person ran can have changed the file.
- Commits are read from git's own log of `HEAD` (`docs/extension.md` 4.3), by the host instead of the editor, once per second while the project is shown.
- A change counts as the person's only when the project's transcripts are read to their ends, 1 s after it was made and 30 s at most. A file that is written again before that is looked at anew, because what it holds then can be of somebody else. One that something goes on writing is told once it rests. A command can outlive its call: in the background of Claude Code, or when a script of Codex waits for it no longer. It counts as running until the transcript tells its end or the conversation goes on after its own end, which ends what the agent had left running. One that was left running in the last half hour before the first call to LEMON counts too, and of its changes only those after that call are looked for. A change or a commit waits for that end 10 s at most, because such a command can be a server. When it is stopped, what was changed beside it is the person's (`docs/extension.md` 4.8, 4.10). Files that a checkout, a merge or a reset wrote, and those Connect wrote, are nobody's. In the middle of a rebase no commit is read. Of the commits made while no host ran, those of a called conversation are told when the project is shown again, and the others only when the host was away for less than a minute. The first look at a project goes back to the first call of the last day.

### 6.8 Conversations that were not called

They are not recorded, not listed, not attached and not answered, whether their hooks run, their rollouts appear in Codex's folder or their threads are loaded in Codex's daemon. The host asks the daemon for threads and resumes only those a call file names. What another program leaves about them in the engine's spool is deleted without being kept, no telemetry of them is stored, and a call of LEMON's tools from one is refused (8.6). This is the rule of a host that was started with `--window on`, which is the only one the app starts. Without it the engine serves every conversation of the folders it knows, as `docs/extension.md` describes; the engine's own tests run it so.

## 7. Allow and deny

### 7.1 Ways a request takes

An agent runs in a terminal or in a desktop app (19). In this chapter "the terminal" is the agent's own side in both; the texts of the window name the agent (7.13).

| Conversation                                                                | Way                                                                                       | Where it is asked                                                            | What the window can answer                                                               |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Claude Code                                                                 | `PermissionRequest` hook                                                                  | in the terminal and in the window at the same time; the first answer counts  | allow, deny with a reason, always, answers to questions, start a plan or ask for changes |
| Codex in the shared daemon (started without `--no-daemon` and without `-c`) | the daemon (`docs/extension.md` 11.6). The hook steps aside at once, so there is one card | in both; the first answer counts                                             | allow, deny with a reason, always, answers to questions                                  |
| Codex outside the daemon                                                    | `PermissionRequest` hook                                                                  | in the window first, then in the terminal (7.6); a question only there (7.4) | allow, deny with a reason, always, "Answer in Codex"                                     |
| Cursor                                                                      | `beforeShellExecution`, `beforeMCPExecution`                                              | in Cursor and in the window                                                  | deny with a reason (7.7)                                                                 |
| work started in the app (12.10)                                             | the engine (`docs/extension.md` 8.2, 8.3)                                                 | in the window only                                                           | everything                                                                               |

### 7.2 How a hook waits

1. The hook looks for the call file. None: it ends (6.8).
2. It hands the payload to the host with `approval.request`. No host, no sign of it within 500 ms (its answer to `hello`), no answer to the request within 2.5 s, or no attached window: it ends without an answer.
3. It asks `approval.wait` again and again, one second at a time. When the host does not answer such a question within 2.5 s, the hook ends without an answer.
4. It prints the decision in the agent's form and ends. When the agent stops the hook (`SIGTERM`, a closed pipe), the host closes the card.

Without an answer from the hook the agent's own question decides, as if the app were not there. The host allows 64 waiting hooks at a time; one more ends without an answer. A waiting hook also ends when the agent's process is gone.

A request that would ask about LEMON's own tools or its `plan` command is answered at once and stored nowhere. Every request keeps its state when the host starts again: one that a hook asked about before is then shown as waiting in the terminal, because nobody listens for the answer any more. One of Codex's shared daemon waits on in both places, because the daemon sends it again; one that does not come again within 1 s was answered in Codex meanwhile, and an answer that LEMON still kept for it goes with it, never to a later request. An answer that the person gives before that is known waits for it, 5 s at most: it goes to Codex when Codex still asks, and decides nothing and makes no rule when Codex had its answer or when the daemon cannot be told. Of several questions in one request those that have their answer keep it; only when one of them was a secret, whose answer is stored nowhere, the request is asked anew. A plan of `set_plan` stays open instead: the call that asked waits on at the next host. When its window does not come back either, the request ends and the call hears that nobody answered. Among the requests of hooks, only those of Claude Code can be a plan or a question.

### 7.3 Claude Code: tools

- Allow is printed as `decision.behavior: "allow"`. `ExitPlanMode` and `AskUserQuestion` take it only with `updatedInput`, which is their own input. Every other tool gets none: Claude Code checks an input that it gets back like a new one, and then refuses what the person has just allowed when the file is one it protects (`.vscode/`, `.mcp.json`, `.git/`), when a link leads out of the folder or when a rule of the person says `ask` (E4).
- Deny is printed as `"deny"` with the message `The person denied this in the LEMON window.` and, when a reason was typed, `The person denied this and wrote in the LEMON window: "<reason>"`.
- Which requests come depends on the permission mode of the conversation (E5): `default` asks for writes, edits, commands, network, files outside the folder and MCP tools; `acceptEdits` for network, files outside and MCP tools; `plan` for the plan file, the plan and questions; `auto` and `dontAsk` for nothing. The app never changes the mode.
- A tool that its MCP server marks with `_meta["anthropic/requiresUserInteraction"]` can be allowed only in Claude Code itself: an allow from a hook does nothing there. Its payload names a tool of an MCP server and has an empty list `permission_suggestions`. The hook does not wait then, and the request stands in the window as one that waits in Claude Code (7.6). In the mode `plan` Claude Code asks for a protected file that a tool names directly without any hook, so LEMON does not see that request.
- The payload has no ID of the call. The host finds the call in the transcript by its agent, tool and input, the oldest first. A path in the input counts as the file it names: on Windows the payload has `C:\work\a.txt` where the transcript keeps the `C:/work/a.txt` that the model wrote.

### 7.4 Questions

`AskUserQuestion` of Claude Code holds one to four questions, each with two to four choices, single or several, and room for the person's own words. The card shows one question at a time with its place (`1 of 3`), the choices with their descriptions, and a field for own words. The answer goes back as `updatedInput` with `answers`: the question's text to the label chosen, several labels joined with `, `, or the words typed. All questions are answered before anything is sent. A set that cannot be shown whole (none, more than four, one without a text) is left to the terminal. An answer has at most 8,000 letters. With one question the last counts of a choice and own words; with several, own words stand beside the labels chosen. `Next` goes on without an answer, and `Send answers` then shows the first question that has none.

Questions of `ask_decision` (8.5) use the same card.

**Codex waits for an answer.** The questions of one `item/tool/requestUserInput` (one to three, each with choices that have a description or with none) are one card like the one above, with the ID of the first question. It is asked in both places in a conversation attached through the daemon, and in the window alone in work that was started in the app. `question.answer` takes `answers` by the text of the question, all of them or none, and Codex gets one answer. Where several questions of one request have the same text, each has its header before it, and a number when the header is the same too, so that none takes the answer of another one. An answer in the terminal ends the whole card, and `dismiss` of one question ends all of them. The answer to a question that Codex marks as a secret (`secret`) is typed without its letters on screen, goes to Codex and is written down nowhere: no record, no answer of the host and no timeline holds it.

**Codex asks and goes on working.** Its tool `request_user_input_async` puts one or more questions, each with choices or with none and always with room for own words, and returns at once. What the person says reaches the agent as a message. LEMON reads the questions where Codex writes them, in the rollout and from the daemon: an agent message with `delivery: "async"` and `questions: [{ title, options }]`, whose ID is the `call_id` of the tool.

- In a conversation attached through the daemon it is the card above, asked in both places. The answers go to the agent in one message of the form the terminal uses: `<send_user_message_question_reply>` around a list of `{ answer, question, questionItemId }`, where `questionItemId` is the text `["request_user_input_async","<call_id>",<place>]`. It goes into the running turn, else it begins one. The terminal closes its own question by it (E7). Titles that are the same get a number, by which their answers are told apart; the message has each title as the agent wrote it.
- In work that was started in the app it is the same card, asked in the window alone, and the answer goes the same way.
- Outside the daemon only the terminal can answer. The request is the line `Waiting in Codex` (7.6).
- A question is over when a message of the person holds a reply with its ID, from wherever it came, and the card goes on with the others. What is left closes when the conversation ends, and when the person writes the agent something else after the turn had ended. Outside the daemon the end of the turn closes it too, because the terminal does not offer it any longer. A question that was skipped in the terminal leaves no trace and stays open until then.
- The agent does not wait, and the request says so (`goesOn`): the conversation, its step, the map and the timeline stay as they are. Only an agent that works in a copy (12.10) waits, once its turn is over: a finished copy ends its agent, and then nobody could answer any more. The answer, another message of the person and `Stop` end this wait. The question and its answer are ticks on the timeline.
- An answer is no instruction. It belongs to the track of the instruction during which the question was asked, also when it begins a turn, and reads `Which color? Blue` wherever it is shown.

### 7.5 Plans

- `ExitPlanMode` of Claude Code and `set_plan` with `ask` of any agent (8.5) make a plan request. The map shows the proposed steps, all still to do. The card says how big the plan is, which agents work in the project and which decisions it keeps, with `Start` and `Ask for changes`. Its title is `Plan: <title>`; a `Plan:` or `계획:` that the title of the plan begins with is not said twice.
- `Start` allows. The conversation goes on in the mode it had before the plan, so edits and commands are asked for as usual.
- `Ask for changes` needs a text and denies with `The person did not approve this plan yet and answered in the LEMON window: "<text>"`.
- A plan of `set_plan` that changes before the person answered takes its request with it (8.2). The card says `The plan changed`.
- When the turn ends before the person answered, the request ends with it (7.8), and the plan stays proposed. The window then says in which conversation it is started and with which words (14.11).
- When the agent proposed a plan with `ExitPlanMode` and reported no steps, the card shows the plan's text and the map stays as it is. The title is that of the plan, else its first heading; the text ends after 256 KB. When the request holds no text either, as when the agent could not write its plan file, the card says so and has no `Size`.

### 7.6 Codex: the hook

Codex waits for the hook before it asks in the terminal. While the hook waits, the terminal shows `Waiting for your answer in the LEMON window`. So the hook steps aside, and the terminal asks, in each of these cases:

| Case                                                        | When                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| no window is attached, or the window is minimized or hidden | at once                                                                       |
| the conversation is attached through the daemon             | at once                                                                       |
| nobody answered                                             | after the time set in the settings: 60 s; 30 s, 2 min and 5 min can be chosen |
| the person chose `Answer in Codex`                          | at once                                                                       |

A request that went back to the terminal stays in the window as one line without buttons, `Waiting in Codex`, until it is known how it ended (7.8). An answer that comes too late is refused with `This request is in Codex now. Answer it there.` The time counts from the request, by a clock that nobody can set. A window that is hidden meanwhile sends it back too.

The answer is allow, or deny with a message. Codex refuses everything else (`updatedInput`, `updatedPermissions`, `interrupt`).

### 7.7 Cursor: only deny

Cursor asks by its own rules also after a hook allowed a command (E9). A hook can stop a command, and its message reaches the agent. So the card of a Cursor command has `Deny` with a reason and `Go on in Cursor`, which lets the command go to Cursor's own question. The line `Cursor asks for permission itself` stands above the buttons. The settings page and `docs/install.md` say the same.

Cursor holds a command back while a hook waits. To keep it quick, the hook waits only for a command the engine's risk rules mark (`docs/extension.md` 16) and no rule of the person covers, only while a window is visible, and at most for the time of 7.6. Every other command passes at once and is recorded.

No hook tells that Cursor asks. While it waits for an answer in its own window, for a command or for a file it wants to delete, LEMON shows the work as going on. What the person refuses there stands in the timeline as denied.

### 7.8 When a card closes

| What happened                      | How it is known                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Within                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| the person answered in the window  | the answer itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | at once                      |
| allowed in the terminal            | Claude Code: `call-started` in the transcript, about 0.1 s after the answer, also for a command that runs for minutes (E10). Codex: the hook is over by then, and its rollout has no line for the start of a command. The host looks once per second for a process below the agent's own that started after the request went to the terminal and runs this command; else the result in the rollout, or `serverRequest/resolved` of the daemon. On macOS there is no look at processes: outside the daemon the card stays until the command has ended | 1 s after the record appears |
| denied in the terminal             | Claude Code: the result with `toolDenialKind`. Codex: `item_completed` with the status `declined`                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1 s                          |
| stopped with Esc                   | the agent ends the hook (Claude Code after about 70 ms) or sends `Interrupt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 1 s                          |
| the turn or the conversation ended | 6.3, 6.6: what was asked until then, except by a subagent that works on                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 1 s                          |

A closed card says for 4 s how it ended (`Allowed in Codex`), then goes. The hook that still waits is let go. A line of the record counts for a request when it is not older than the hook that asked: its time (`at`) goes with the request, so an answer that the person gave in the agent at once, before the host had heard of the request, closes the card too. A decision that arrives after another one decided is refused with a sentence that says what happened. When the record tells of another answer in the terminal just after the window's was taken, the terminal was first and the agent follows it: the card says so, and a hook that had not heard the window's answer yet ends without one. A turn that was stopped says `Stopped`, one that ended `The turn ended`, and a result that is checked again (12.8) `Checking again`. A request that a rule allowed as it came is in no list.

### 7.9 Always

- `Always` opens a small menu with what the rule would cover, made by the host from this request: the command's first words (`npm install …`), edits in a folder, one tool of a server. The person chooses one; the request is allowed and the rule saved.
- Rules are the engine's (`docs/extension.md` 8.4), kept per project in `<root>`. They hold for every called conversation of the project and for work started in the app. The agents' own permission settings are not changed. Rules that the engine keeps for all projects, and those of its choice of tools, do not count for a called conversation: the agent has settings of its own for that. A rule is saved only as the host offered it. For a request of a hook the engine's other answers (allow for this session, deny and stop) do not exist.
- A request that a rule covers is allowed without a card, and the timeline says which rule did it. A request with a risk the rule was not made for asks all the same.
- The default rules of the engine for reading commands hold for work started in the app. In a terminal conversation the agent does not ask for these.
- The settings page lists the rules of each project and removes them.

### 7.10 Subagents

A subagent's request comes the same way, with its kind and ID. The card names it: `Claude Code, Explore`; without a kind `Claude Code, sub-agent`. The main turn can be over while the subagent waits (E3); its card stays open then.

### 7.11 The agent is never blocked

| Situation                                  | What the agent notices                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| app closed                                 | nothing: the hook ends within 200 ms (p95), and its own question is there               |
| app killed, or closed while a card is open | the hook ends within 1 s without an answer                                              |
| host stopped or hanging                    | the hook ends 500 ms after it has read the request, or 2.5 s after the host's last sign |
| window hanging                             | the host counts it as gone after 3 s                                                    |
| conversation not called                    | the hook ends within 50 ms (p95)                                                        |

### 7.12 Several requests

The oldest is open, the others stand below it as one line each and open with a click. After an answer the next one opens. An answer goes to one request: a second press within 0.7 s does nothing. A card that the person opened or began to answer stays open until it ends, also when an older request appears. A request that waits in the terminal is never the open one. After the last answer the focus goes to the map.

### 7.13 What a card says

| Row                                              | From                                                                                                                                                        | Kind                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| the request in a few words (`Install date-fns?`) | the host's description of the command or edit                                                                                                               | LEMON's inference                              |
| command, or files with + and −                   | the request                                                                                                                                                 | fact                                           |
| Reason                                           | the agent's own words: the call's description, else the sentence it wrote before the call, as long as it has only read, searched or kept its own list since | agent's claim, in quotation marks              |
| Connects to, Changes, Undo                       | the engine's reading of the command (`docs/extension.md` 16)                                                                                                | inference; a row that is not known is left out |
| Rule                                             | the rule that would have covered it, or none                                                                                                                | fact                                           |

`Rule` stands in Pro. `None matches` stands there where the request can be allowed here, else there is no row. `Undo` is known for edits inside the project, packages and a forced push. `Risk` stands only for what the engine calls dangerous (`docs/extension.md` 16).

An agent runs in a terminal or in a desktop app (19), and LEMON does not know in which. So the texts of the window name the agent where they mean its own side: `Answer in Codex`, `Waiting in Codex`, `Allowed in Claude Code`, never "the terminal".

A reason has at most 500 letters, the words to a plan 8,000. `Connects to` names the registry of the package manager when the command names none. After 200 changed lines a button shows the rest. Lite shows the names of files without their folders. A link to a file of this computer says the name of the file and not where it lies, here and in the events; a link to the web keeps its address. The title of a plan is `Start with this plan?`, that of a result `Apply to main?` with the name of the branch, in a folder without one `Apply to the project?`. A result is named after the work as it was given, not after the step that was worked on last. Where a card, a dialog of 12.8, the comparison or the properties show what an agent wrote, its marks of code, strong and emphasis are drawn and not written.

The request `apply` counts its minutes from the moment the result could be applied, not from its checks: Claude Code can go on by itself while they run. It has its files, checks and buttons in Lite (11.7). In Pro its card has the head and `Check and apply`, which opens the dialog of 12.8. `Later` sends nothing: the request stands below the others until it is opened or the window closes.

**The title is a question in a few words.** It names the deed, and the card has the whole command or the files below it.

- Packages: `Install date-fns?`, `Install date-fns and luxon?`, `Install 3 packages?`, `Install the packages?`, the same with `Remove` and `Update`, when the command does nothing else.
- A command of at most 48 characters as it is, without a `cd <folder> &&` before it and a filter behind it that only shortens the output: `Run npm test?`. A longer one is named by the programs it starts, three at most and in the letters of the command: `Run git status, node and 2 more?`, `Run Set-Content?`.
- `Edit csv.mjs?`, `Create csv.mjs?`, `Edit 3 files?`, `Connect to registry.npmjs.org?`, `Search the web?`, `Use create_issue of github?`.

The timeline and the records keep the engine's title with the whole command.

### 7.14 Which of two versions

Two agents that did the same task, each in a copy (12.10), may have changed the same lines. LEMON puts together what fits. Each file that does not is a request of the kind `conflict` in both modes; `coderun.resolve` answers it. It has the ID `<run>:<path>`, `via: "run"`, names every agent of the Run (`agents`) and takes only `answer`. After a choice the next file is a new request, and so is the same file when the version of a third agent does not fit either (`<run>:<path>#2`).

- **The title** asks about the first example (below) for which the two versions answer differently: `What should 03/04/2026 give?`. Without one it names the function, else the file: `Which parseDate()?`.
- **Each version** has the marks of its agents, what it answers for that example, without one the name of its agent, and one line in the agent's own words: what it said of its result, else its reason for the change of that file, else nothing. `Choose` takes this version at every place of the file where the two differ.
- `Then` says what follows: LEMON puts the rest together and runs the checks again, with their number where it is known (`checks`: null when nobody knows, 0 when the project has none).
- `Have them combined` (Pro) and the field for own words (Lite) hand both versions to the agent that began first (`agent-merge`, with `words`). It works in a copy of its own, with its own sign-in, and its requests come like all others.
- In Pro the open card brings the tab with both versions beside each other (12.10).

**Examples.** The first instruction of a Run with several agents tells each of them that another agent has the same task. It asks for `report_result` (8.5) when the work is done: what this version does, in one line of at most 60 letters, and up to 5 examples, each with what goes in, as the task writes it (40 letters), and the command that shows what comes out. LEMON takes an example only when this agent ran the very command in its copy during this Run, by itself or in one line with others (`;`, `&&`, a new line): a rule or the person has let it through already. Out of such a line it takes only what ran for certain: the line went well, the command stands behind no `||` and behind no `&&` that can have failed, and what stands before it leaves the shell as it was (a program that LEMON knows for that, or a `cd` to a folder that is there). For every other one the answer to the agent says to run it by itself and to report again. When the versions differ, LEMON runs each command once for each version, then once for the state both began with, one after the other, 10 s at most each. Each run has a new copy at that commit, with the installed packages of the project; none is in the folder of the project or in an agent's copy. It runs in the shell its agent uses: on Windows Git Bash for Claude Code, PowerShell for Codex and Cursor, and for Claude Code where there is no Git Bash. Two versions answer differently when their standard output differs in its first 4,000 characters. The screen shows the first line of it, 60 letters at most, that the command ended with an error, or `> 10 s`.

## 8. The plan

### 8.1 What it holds

```ts
Plan { id, workspace, number, title, state: "proposed" | "active" | "done" | "replaced",
       from: "reported" | "todo", features: Feature[], steps: Step[], percent: Percent,
       created, updated, seq }
Feature { id, name, after: string[], order }
Step { id, feature, name, size: 1|2|3|4|5, after: string[], state: "todo" | "doing" | "done" | "dropped",
       now: string | null, share: number | null, tasks: { name, done }[],
       owners: string[], started, ended, order, by: Source, reason: Reason | null }
Reason { kind: "added" | "split" | "dropped" | "resized" | "moved", text, at, conversation }
Percent { value, done, total, estimate: boolean, was: { value, reason, at } | null }
Source { kind: "claim" | "inference" | "fact" | "person", conversation: string | null, at }
PlanChange { id, plan, at, conversation, op, step, reason, before, after }     // before, after: percent
```

- `name` is a feature in the language of the conversation, 1 to 40 characters. The host refuses a name or a `now` with a path or a file name in it and says what a good one looks like. The title and the reasons may name files.
- `now` is one line of at most 60 characters: what is being built at this moment. A title has at most 80 characters, a task 60, a reason 160; a plan at most 60 features and 400 steps, a step 40 tasks. The ID of a step is the agent's own: small letters, digits and hyphens, at most 40. The 400 steps include dropped ones.
- A proposed plan becomes active when the person starts it or when its first step begins. One whose steps are all finished by then is done at once.
- Only a step that has begun has finished tasks. What a report says is finished in a step that is still to do is stored as not finished.
- `owners` are the conversations that reported work on the step. More than one is possible.
- A step waits when a request of one of its owners is open and the step is the one that owner works on. This is a fact the host adds; nobody reports it.
- Every value keeps its source. Names, sizes, order and states are the claim of the conversation that reported them; the percentage and an equal size are LEMON's inference; a start time and an open request are facts. A passed check changes no source.

### 8.2 One plan for a project

- A project has at most one plan that is `proposed` or `active`. A conversation that is called later, of the same agent or another one, gets it with the call and works on it.
- `set_plan` takes the place of a plan that is only proposed, and of one in which nothing has begun when the same conversation made it.
- A new plan starts when the one before is `done`, or when the person asked for a new one: `set_plan` with `replace` and the reason. The plan before becomes `replaced` and can be looked at in Pro (12.9).
- At most one request asks about a plan, and only about the plan as it is. When a proposed plan is sent again, replaced or begun by work before the person answered, its request ends, and the call that waits for it hears that the plan changed and that `get_plan` answers the present one.
- Reports of several conversations are taken one after the other. Each is checked against the plan as it is then and applied whole or not at all.
- Without `ask` a plan is active at once, with `ask` it is proposed. A plan that is replaced by the same conversation before anything began keeps its `id`, number and time.
- Work that was started in the app joins the plan like a called conversation (12.10).
- The to-do list an agent keeps of itself is the plan `todo-<session>` (`from: "todo"`), used while nobody reported a plan.

### 8.3 Changing it

A step is started, moved forward, finished, taken up again, added, split, dropped, resized, renamed or moved behind other steps. Adding, splitting, dropping and resizing need a reason. A split step is replaced by its parts, which take over what comes before and after it. A step that is finished takes its open tasks with it. The parts of a split may say their `state` as the steps of `set_plan` do. A plan is done when at least one step counts and every one that counts is done; a step that is added or taken up again makes it active. A plan without a step that counts stays active at 0% until a step is added or a new plan replaces it. A dropped step stays in the plan as dropped and counts for nothing. A step that others wait for can be dropped: what came before it then comes before them. A step cannot come before itself, directly or through others. Each change is kept with the percentage before and after. `done` on a finished step changes nothing; `start` and `now` on one are refused with the hint `reopen`; a finished step cannot be split.

### 8.4 The percentage

`value = round(100 × Σ size × part / Σ size)` over the steps that are not dropped. `part` is 1 for a finished step, 0 for one that has not started, and for a step in progress the finished share of its tasks, else the share the agent gave, else 0. When every step is finished the value is 100 and `estimate` is false; before that the window writes "estimate" beside it, and 99 is the highest value while a step is open.

When a report makes the value fall, `was` holds the value before the report and the reason of the change in it that took the most, until the value has passed it again, and the window shows both (`Was 54%, the plan grew`). A step can be reopened without a reason: then the value stands alone (`Was 54%`). At 100 `was` is gone.

A feature's percentage is the same sum over its own steps. `host/src/plan/percent.rs` holds the rule once, with a test against values worked out by hand.

### 8.5 Tools for the agents

The MCP server `lemonade` offers:

| Tool                                                                        | Input                                                                                                          | What it does                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get_plan`                                                                  | `{}`                                                                                                           | the plan with the IDs, states and sizes, and who works on what                                                                                                                                                                                                                       |
| `set_plan`                                                                  | `{ title, features: [{ name, after?, steps: [{ id, name, size, after?, state?, tasks? }] }], replace?, ask? }` | makes the plan. `id` is a short word of the agent's own (`read-dates`). `replace` is the reason for a new plan. With `ask` the call waits until the person starts the plan in the window or asks for changes (7.5)                                                                   |
| `report_progress`                                                           | `{ changes: [{ op, step, … }] }`, 1 to 40 of them                                                              | `start` (`now`), `now` (`text`, `share`), `task_done` (`task`), `done`, `reopen`, `add` (`name`, `size`, `feature`, `after`, `before`, `tasks`, `reason`), `split` (`into`, `reason`), `drop` (`reason`), `resize` (`size`, `reason`), `rename` (`name`), `move` (`after`, `reason`) |
| `ask_decision`                                                              | `docs/extension.md` 10.3                                                                                       | a question for the person                                                                                                                                                                                                                                                            |
| `note_assumption`                                                           | 10.2                                                                                                           | an assumption, shown as open until the person confirms it                                                                                                                                                                                                                            |
| `report_step`                                                               | 9.1, without `plan`                                                                                            | why: a theory, a cause, a choice, a check and its result                                                                                                                                                                                                                             |
| `report_result`                                                             | `{ says, examples?: [{ input, command }] }`                                                                    | what this version does, for the comparison with the other agent's (7.14). Only in work that several agents do at the same time in a copy each. Refused whole when `says` is empty, longer or has a second line                                                                       |
| `get_decisions`, `get_code_flow`, `impact_of`, `why_line`, `recent_changes` | 10.2                                                                                                           | reading what LEMON knows about the project                                                                                                                                                                                                                                           |

- Codex keeps the list of tools it read at the start of a thread, and every tool costs tokens in conversations without a call. So Codex and Cursor get the first six tools; the others are there through the `lemonade` command.
- An answer says in one line what was stored and the percentage. After a `done` it names what the conversation still has in progress beside this report, and a step whose last task was reported: a finished step that nobody reports would stand on the map as stopped once the conversation ends. A step that another conversation took over since is not asked of the first. A refused report says what was wrong and what to send instead, and stores nothing.
- When the person took back changes of a conversation (12.8), the next answer of `get_plan`, `set_plan` or `report_progress` to this conversation says so once: which files, when, and that a step which is not done any more is reopened. It is told of undos in LEMON alone.
- An `ask_decision` that waits when the window closes gets within 1 s the answer it gets without a window, and its question closes.
- The names do not repeat Codex's own `update_plan`.
- `set_plan` with `ask` answers Cursor after 50 s that the request stays open, because Cursor ends a call that takes longer. An answer that comes after that is told once, with the next answer of a tool for the plan.
- The agents of work that was started in the app have the tools of a called conversation; their first text (5.4) says that the person started the work in LEMON. What a Codex agent reports before Codex has named its conversation moves to that name with it.
- `"<root>/bin/lemonade" plan get|set|report --conversation <id>` does the same with JSON from standard input. The app's hook allows this command, and only this one, without asking the person. It starts no host, waits up to 1 s for one that is just being started again, and ends with 5 when no window is open. In a sandbox that lets no connection out, as Codex runs the commands of its agent, it ends with 1 and says so, because a window can be open: it names the tools, and the command itself outside the sandbox. A call whose answer was lost with its host waits up to 5 s for the next one, is sent to it once more under the same ID, by this command and by the MCP server, and is done once. The wait for the person's answer changes nothing and is asked again for those 5 s, however often its connection is lost: a host that is killed on Windows can take a caller in for a moment more. `lemonade plan --help` and the refusals of a wrong form show the JSON.
- The hook knows that command only in the form the first text gives for the shell of the agent, and only for the conversation that asks. In bash and zsh the JSON follows in a here-document with a quoted word. In PowerShell (Codex and Cursor on Windows, and Claude Code's tool `PowerShell`) it stands in front as a here-string in single quotes that is piped to `& "<root>/bin/lemonade.exe"`, behind `$OutputEncoding=[Text.UTF8Encoding]::new($false);`, without which Windows PowerShell 5.1 sends ASCII. What a shell could read in another way is a request like every other.

### 8.6 Only in called conversations

- Claude Code: the server of an uncalled conversation answers `tools/list` with an empty list. It looks four times a second for the file `calls/live/<pid>-<start>.json` of its parent process, switches its tools on with `notifications/tools/list_changed` and off again after `/clear` (E11). It writes `calls/live/<pid>-<start>.ready` so that the hook of the call knows that the tools are there.
- Codex and Cursor: the tools are listed always. In an uncalled conversation each answers `LEMON is not open for this conversation, so nothing was recorded.`
- The identity of the caller comes from the process in Claude Code, from `_meta.threadId` in Codex, and by `docs/extension.md` 10.5 in Cursor.
- Our own tools never make a card: in the mode `plan`, where Claude Code asks about them despite the permission entry, the hook allows them (P1, P2).

### 8.7 Agents that report nothing

1. The agent's own to-do list (Claude Code's tasks, Codex's `update_plan`, Cursor's to-dos) is drawn as one feature, named by the conversation's title, with its items in order and all sizes equal. `from` is `todo`. How LEMON follows such a list is in `docs/extension.md` 9.2.
   - A list in a text is none, be it the plan of a plan mode or something the agent said: nobody tells how far its lines are.
   - A list whose items are all done is over with the next instruction, and what the agent adds then begins another one. What was done for the first belongs to no item of the second. A list with open items goes on.
   - An item that the agent takes off its list leaves the map, and so does an open list that it empties: the next newest list of the project takes its place. A finished list that it clears away stays as it was.
2. Without a to-do list the map shows only the way so far: the finished instructions and the current one, and "No plan" in the place of the percentage (`free`). The line of the current one says what the agent did last for it: `Reading files`, `Changing files`, `Running checks` or `Running a command`. An instruction that the agent did not finish has no check: `Stopped` stands on it, as on a step whose conversation has ended (11.2). The person stopped its turn, also before the agent's first word, an error ended it (a limit is reached, the account does not have the model), or the conversation ended in it. The agent's own record says how a turn ended, also when it is read after the end of the conversation was heard. In a copy (12.10) an instruction tells how the work at it stands, whoever does it: each agent that LEMON gave it to, and a later attempt after one that failed. It goes on while one of them works or waits, with the mark, the request and the last deed of that one. The result of a copy, and two versions of a file (7.14), wait for the person at the last instruction that an agent of the copy has begun with, with that request and the minutes since it came, also when the conversations are over. It is stopped when the last turn of one of them was cut and nobody goes on with it, as long as the work has no result. A message is an instruction to the agent it was written to. One that did not arrive (`docs/extension.md` 7.1) is nobody's work, in the folder as well: `Stopped` stands on it, and the agent is still at the words before it. `Stopped` also stands on one that its agent has not begun with in time (12.10), for as long as that is so, also when the work in a copy has its result from before it: that result has nothing of the message. An agent, and a later attempt of it, stands at the last words of the person that it got and has begun with: an instruction before them whose turn was cut stays stopped until the work has a result. A call without a task stands there only while the agent works on it. LEMON makes up no steps.
3. When the agent reports a plan later, that one takes over.

## 9. Protocol

Protocol 1 of `docs/protocol.md` with the methods of `docs/extension.md` section 22.1. All are local; the app opens no remote connection. New or changed:

| Method                      | Caller                      | Params                                                                                   | Result                                                                                                                                                                                                                                                                 |
| --------------------------- | --------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.attach`                | window                      | `{ pid, version, visible }`                                                              | `{ version, app: 1 }`; the connection that called it is the window's lease                                                                                                                                                                                             |
| `app.beat`                  | window                      | `{ visible, focused, project }`                                                          | `{}`; once per second and at each change                                                                                                                                                                                                                               |
| `app.state`                 | window                      | `{ project?, after? }`                                                                   | `AppState` (9.1)                                                                                                                                                                                                                                                       |
| `app.events`                | window                      | `{ project, before?, after?, limit?, kinds? }`                                           | `{ seq, events, more }`: recorded events of a project for the timeline and the list of events (12.5, 14.6), 5,000 at most, the oldest first. With `after` it is whole up to `seq`, from where the page asks again while there are `more`                               |
| `app.words`                 | window                      | `{ project, events }`                                                                    | `{ words: { event, text }[] }`: instructions and messages as they were written, where an event has one line of them (14.7); 100 events at most. The first 20,000 letters of each are kept, and one that was longer ends with `…`                                       |
| `app.settings`              | window                      | `{ codexWaitMs?, change? }`                                                              | the settings the host needs                                                                                                                                                                                                                                            |
| `app.empty`                 | window                      | `{ project, change }`                                                                    | deletes the records of a project (14.4); refused while a conversation started in the app works or a Run is not ended                                                                                                                                                   |
| `app.changes`               | window                      | `{ project, since, until? }`                                                             | `{ sets, files }`: what each task changed in the project's folder since then, and what no commit holds yet (12.7)                                                                                                                                                      |
| `app.compare`               | window                      | `{ run, path }`                                                                          | `Comparison`: two versions of one file beside the state both began with (12.10)                                                                                                                                                                                        |
| `app.stop`                  | window                      | `{ change }`                                                                             | stops all work that was started in the app (10.3): `{ stopped }`                                                                                                                                                                                                       |
| `app.open`                  | window's own program        | `{ root, change }`                                                                       | `{ project }`: lists the project of a folder the person chose (12.10)                                                                                                                                                                                                  |
| `check.command`             | window                      | `{ project, path? }`                                                                     | what `Run its checks` runs (12.2): `{ command, whole }`, null without one                                                                                                                                                                                              |
| `check.failed`              | window                      | `{ project, path }`                                                                      | what the newest check says of the tests that failed and lead to this file: `{ event, at, tests: { path, title, lines }[] }` with the first eight lines of each, null when none failed (12.4)                                                                           |
| `check.run`, `check.stop`   | window                      | `{ project, path?, change }`, `{ event, change }`                                        | `{ event }`: the check, which is in `app.events` from its start on                                                                                                                                                                                                     |
| `flow.uses`                 | window                      | `{ workspace, folder?, paths, scope? }`                                                  | `{ revision, uses: { from, to, symbol, kind, changed? }[] }`: every name these files take from other files of the project, and other files from them (12.3). With the `scope` of a change `changed` says whether a line written by it takes a name that it changed too |
| `app.storage`               | window                      | `{}`                                                                                     | bytes per project and in all                                                                                                                                                                                                                                           |
| `call.open`                 | hook, command               | the call file                                                                            | `{ project, window, plan }`                                                                                                                                                                                                                                            |
| `call.event`                | hook                        | `{ agent, conversation, event, at?, reason?, next? }`                                    | `{ window, plan }`                                                                                                                                                                                                                                                     |
| `call.list`, `call.forget`  | window                      | `{ project? }`, `{ call, change }` or `{ project, change }`                              | the called conversations                                                                                                                                                                                                                                               |
| `approval.request`          | hook, MCP server            | `docs/extension.md` 8.7, and `{ agent, conversation, payload, process, at? }` for a hook | `{ approval, decided }` or `{ leave: true }`                                                                                                                                                                                                                           |
| `approval.wait`             | hook, MCP server            | `{ ids, timeoutMs }`                                                                     | `{ decided, leave }`; `leave` names requests the hook must let go                                                                                                                                                                                                      |
| `approval.decide`           | window                      | adds `answers?` (7.4) and the decision `terminal` (7.6)                                  | the request                                                                                                                                                                                                                                                            |
| `plan.show`                 | window, command, MCP server | `{ workspace }` or `{ plan }`                                                            | `Plan \| null`                                                                                                                                                                                                                                                         |
| `plan.list`, `plan.changes` | window                      | `{ workspace }`, `{ plan, limit? }`                                                      | plans, `PlanChange[]`                                                                                                                                                                                                                                                  |
| `plan.set`, `plan.report`   | MCP server, command         | 8.5, with `conversation`                                                                 | `Plan`                                                                                                                                                                                                                                                                 |
| `hello`                     | all                         |                                                                                          | gains `app: 1` and `build` (3.3)                                                                                                                                                                                                                                       |

Every method that changes something takes `change` and stores its answer (`docs/protocol.md`). Hooks that wait use at most 64 waits; the limit of connections is 256.

### 9.1 `AppState`

The types are `shared/app.ts` and `shared/plan.ts` with the same names in `host/src/app/model.rs` and `host/src/plan/model.rs`: `AppState`, `Project`, `Call`, `AppRequest` with its five kinds of detail, `Plan`.

- A called conversation is named `<agent>/<conversation>` everywhere.
- A request says what answers it (`via`): `approval.decide` or `question.answer` with its `id`, for work in copies `coderun.approve` or `coderun.resolve` with its Run; which answers it takes (`can`); and what `Always` could cover (`offers`).
- A request that ended stays in the list for 4 s with how it ended and who ended it (7.8).
- `records` is what the host says of its store (16.1): it cannot write now, or a store it could not read is kept under another name, with its place. It is null when there is nothing to say.
- `runs` is the number of the newest change of a Run in any project. The page asks `coderun.list` again when it is another one. That list has the newest 50 and everything that has not ended; for older work on screen the page asks with its `run`.
- `running` counts what runs (3.2). `app.stop` stops exactly this: Runs are interrupted, so their copies stay and `coderun.resume` opens them again: what an agent had finished stands, and a turn that was cut is a failed attempt with `Try again`, whose next one goes on in the same copy (one whose agents have not begun yet ends, 12.10), and called conversations are not touched.
- An event (`AppEvent`) is stored in the same transaction as the row it comes from. What the engine recorded keeps the ID of that event, which is `ChangeEdit.event` too. The order is the time, then the ID. Its step is the one its agent worked on at that moment, from the reported plan, else from the newest to-do list; an event that begins or ends a step belongs to that step. `at` is when the agent called a command. `ok` is null for commits, undos and the merge of the copies, and true for a merge that was applied. `denied` is there, and true, for what was not let through, whoever refused it; `ok` is false then. `stopped` is there for an instruction that the agent did not finish (8.7), and says when its turn was cut. `unsure` is there for a message that its agent has not confirmed in time (12.10): `start` where it was to begin a turn, which changes nothing of how the work stands, and `turn` where it was written into the one that ran, whose end is told of it. In a copy `calls` of an instruction names the conversations that worked at it, and the first one says in `whole` when the whole work was cut, which is null while it goes on and once it has a result. A text has at most 200 letters.
- In work of the app the first instruction and every message of the person are prompt events. In a copy `prompt` of all of them is the first one; in the folder each is an instruction of its own, as in a called conversation. LEMON's own events (merge, checks of the merged result) have no conversation (`call: null`).

The window waits with `journal.wait` and asks `app.state` with `after`, which answers only what changed. What changes without a row, such as a branch, a request that ended 4 s ago or how much of a transcript is read, raises the number too, also when another connection, such as the window's own program, was given the change first. A view asks for its own data (`flow.graph`, `changes.list`, `app.events`) when it is on screen and something it shows changed.

### 9.2 Tables

New in the engine's store, schema version 3: `called` (the called conversations; `calls` are the engine's tool calls), `app_projects`, `app_settings`, `plans`, `plan_features`, `plan_steps`, `plan_tasks`, `plan_changes`, and what a permission hook asked beside its approval. Each module names its own tables, `journal/schema.rs` creates them, and a test opens a store of 1e1ff9cb and finds every row as it was. The app's store starts new; it never opens a store of the extension.

## 10. The window's program

### 10.1 Main process

Installs and starts the host (3), holds the lease, waits for changes, connects agents (4), shows notifications, brings the window forward (5.7), opens files in the person's editor. It asks the host only for the methods in `desktop/methods.ts`; anything else the renderer names is refused before it is sent. What only hooks and agents call is not in that list. The link replaces an older host only while no question of the page is open.

### 10.2 Renderer and bridge

Context isolation, no Node, a strict Content-Security-Policy, no navigation, no new windows (decision 005). The bridge has three members: `call(method, params)`, `on(listener)` for changes and window state, and `act(action)` for the window's own things (minimize, maximize, close, connect, open in editor, copy, choose a folder). A refusal arrives with its code and arguments, so the page says it in the language of now, also when that changes while it stands there; only a refusal without a code is said as it came. All content of a project is text to the page, never markup.

### 10.3 The window

- 1440 × 900 at the first start, at least 480 × 640, without the system's frame, with the title bar of the drafts (38 px). Size, place, mode, theme, language, panel sizes and the project on screen are kept in `<root>/app/`. A window that would be off every screen comes back onto one.
- Closing the window ends the program. When work started in the app still runs (`running` of `AppState`), one sentence says that it goes on, with `Close` and `Stop it and close`. A second close, or a page that does not answer within 2 s, closes at once. What runs is counted anew at that moment, for 1 s at most. The question has `Close`, which has the focus, and `Stop it and close`; a refusal stands in it. SIGTERM, a shutdown of the system and `--quit` close without the question. When the page crashes it is loaded again, at the fourth crash within a minute only after that minute.
- The page keeps the last state it showed while the host is away, marked as such (14.1).

### 10.4 One state, two modes

Lite and Pro read the same store. The switch in the title bar changes the mode at once and keeps the project, the open request and what was typed in it. No data is loaded again.

### 10.5 Notifications

- A request that arrives while the window does not have the focus gives one system notification: the project, the agent and the request in a few words. A click brings the window forward with this request open, or with the project alone when it does not wait any more. The same request gives no second one. Several requests within 2 s give one with their number, and a click opens the first of them that still waits. A notification goes when none of its requests waits any more. A request that waits in the terminal gives none.
- A plan that is finished gives one when the window does not have the focus.
- Windows keeps notifications in its notification centre, also after LEMON was closed. A click there starts LEMON when it is not open, and opens the same. So a notification carries the IDs of its project, conversation and requests, and the Start menu entry and the window name one fixed class for the clicks (`ToastActivatorCLSID`). A program that runs from its sources has an ID and a class of its own, and leaves the entry of an installed LEMON as it is.
- The window never comes forward by itself and never takes the focus from another window.
- The settings turn notifications off, for all or for finished plans. "LEMON is open" (5.7) is not one of them. A change of the settings that has one value that does not fit is refused whole.
- Buttons in a notification are not used: they do not exist everywhere, and an answer belongs beside the facts.

### 10.6 Opening files in an editor

`Open in editor` uses the editor of the settings: found on this computer by its command (`code`, `cursor`, `zed`, `subl`, `idea`), opened at the line, or the system's own program for the file. The person's VS Code profile is not changed. A path is opened only when it is inside the project or one of its worktrees. A file the system would run is shown in its folder instead.

## 11. Lite

Lite has a title bar, the plan map and the requests. It has no other function: no settings page of its own content (the gear opens the common settings), no start of work, no code.

### 11.1 Title bar and header

The mark, the project's name with its menu, the switch `Lite Pro`, the gear, the window buttons. Above the map at the left: the plan's title, the percentage with `estimate`, its bar, and the line of 8.4 when the value fell.

A plan whose steps were all dropped says `No steps left`. Beside a finished plan `Still at work: …` names the agents that have a turn; one whose result waits for the person is through with it. A finished plan has `Ready` in its goal. A plan whose title is a version and nothing else has the number in front of it: `0.4 ready`. When another plan takes the place of the one on screen it fades in, and `New plan, in place of …` stands for 60 s unless the former one was finished.

### 11.2 Blocks

| Look                                                   | Meaning                                                                           |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| see-through grey                                       | to do                                                                             |
| solid with a check                                     | done                                                                              |
| dark border, filled from the left as far as it is done | in progress, with one line on what is being done, the agent and the minutes       |
| yellow                                                 | waits for the person                                                              |
| quiet border, filled as far as it was done             | its conversation has ended (5.9); `Stopped` stands where the minutes were         |
| dashed, struck through, with the reason below          | dropped; shown until a later change of the plan that has a reason                 |
| new block with a plus and the reason above             | added; the reason stays for 10 minutes and goes earlier when the step is finished |

While a step waits, its line says what is asked for (`Asks to install a package`, `Asks to run a command`, `Asks to change files`) and not what was done before; where the person picks between two versions the step keeps the words of the agent. A result names its branch (`Asks to apply to main`), and a request that only the agent itself can take an answer to says `Asking in Codex`. A dark line is the way already gone, a grey one the way ahead. A block says a feature, never a file. A feature that is one step of the same name has no heading: the name stands once. A step done by one of several agents carries that agent's icon.

A step waits when an open request names it, and its minutes count from that request; a finished step keeps its check. A step in progress stands still when all its owners have ended. A finished step carries the mark of its agent when another step of the same feature with the same steps before it was done by another one.

**Long names.** The name of a step takes two lines (17 px each) when it does not fit in one, and is cut after them. One line with an ellipsis: what is being done, a feature's name (it keeps its percentage and ends 12 before the next column), the plan's title (at most 720 px, 80 less than the map), the project (232 px) and the branch (168 px) in the title bar, files and folders everywhere. A step with two agents shows their icons without names. The whole text is in the tooltip and is what a screen reader reads.

### 11.3 Where the blocks stand

The drafts place the sample by hand. The app computes the same picture by rules, for any plan:

- Block 180 wide; 40 high, 80 while in progress or waiting; goal 100 × 60; the trunk at x 40, the first column at x 60, corners 8.
- **Column** of a step: one more than the largest column of the steps before it, in any feature.
- **Row**: features from top to bottom in the plan's order, each with its heading 24 above its first block. Inside a feature a step continues on the line of the step before it. A row that branches off a step stands 100 below it, rows that begin apart stand 80 apart. A step where branches meet that began apart stands in the middle between them, and both sides make way for it.
- **Gap** between two columns: what is left of the width after blocks, goal and margins of 60, divided by the number of columns, at least 40 and at most 120. Before a plan is drawn smaller the margin at the right goes down to 40. The request panel takes 360 off the width, so the gap shrinks while the panel slides in, and no block is covered.
- **Space** between the features: the free height divided in steps of 20, the rest to the first ones, between 100 and 140 from the last line of one to the first line of the next. A tall or opened block pushes what is below by steps of 20.
- A line between two features leaves the block before at its lower or upper edge and joins at the left. Where something stands in its way it leaves behind the block, 12 from it. A step that already comes before through another one has no line of its own.
- A dropped step keeps its column, 100 below the last line of its feature and without lines, until its mark goes (11.2).
- The goal stands behind the last column, joined 20 before it, at the middle of the first and the last line as the plan has them without states, so it stands still while blocks grow.
- A plan that does not fit at the smallest gap is drawn smaller, down to 75%. Below that the map shows one block per feature (11.4), and steps again from 80%. The request panel does not turn steps into features: that is decided by the width without it, and beside it the steps stay at 75%, with the block of the request in view.
- What is still too wide at 75% goes on to the right. A state changes the scale only of a plan that fills the height.

### 11.4 Far

One block per feature, 160 × 44, gap 48, 88 from row to row, goal 92 wide, lines turn at 24, filled as far as the feature is done, with the agent at work and the percentage. Columns follow `after` of the features and the links between their steps. A feature without a step that counts has no block here and no row in the narrow list (11.8): what waits for it waits for what comes before it. A click on a feature zooms to its steps. The wheel and a pinch zoom at the pointer, dragging moves, `Fit` (key 0) shows everything.

### 11.5 A block opened

A click or Enter opens a step in place: its tasks with their state, who works on it since when, or who worked on a finished one and how long it took (`under 1 min`, `4 min`), and `See the code in Pro`, which switches to Pro with the files of this step marked. Escape closes it. The opened block is 264 wide, less where the gap is small, and moves what is below. The first open task is the one at hand; eight tasks are seen, the others scroll.

### 11.6 Change

New blocks and branches appear where the rules place them; the others move there within 240 ms. Nothing jumps: a step keeps its row when a state or a text changes and when steps are added. One that is moved behind another step, dropped or split can change its row or that of a neighbour that would be crossed. With reduced motion everything stands at once. The map follows the work: when the block in progress leaves the visible part, the map moves so that it is in view, unless the person moved the map in the last 30 s. A visit in Pro leaves the map where it was. The arrow keys follow the lines from block to block; on the map itself, or with Shift, they move it by 80 px. `+` and `−` zoom by a quarter, 0 shows everything.

### 11.7 Requests

- The panel (360 wide) slides in from the right within 240 ms when a request arrives and out after the last answer. The map makes room (11.3) and is not covered.
- It shows the oldest request open and the others below it (7.12). The block that waits is yellow, and the block of the request on top is the strongest. It lists the requests of every project (5.8). In a panel lower than 305 px the open card scrolls away with the rows.
- `Allow once` (Alt A), `Always` with its menu below the button, `Deny` (Alt D). `Deny` opens a field for the reason with `Back` beside it; Enter sends, an empty reason is allowed. A question takes a choice or own words. Several questions of one request stand one after the other (`1 of 3`) and are sent together.
- A plan that is only text (7.5) stands in a box of at most 300 px that scrolls.
- A request that waits in the terminal (7.6) has no buttons and says so; its block stays yellow. One that was answered there says how for 4 s (7.12).
- `apply`: the files with their reasons, the checks and whether the main folder changed, `Apply <n> files` and `Later` (12.8). `Later` keeps the request below the others.

### 11.8 Narrow

Below 760 px the features become a list with their percentage and what is being done, and the open request stands under it. The list takes what it needs, up to half of the window. In a low window, such as one with a larger interface, only its head has to stay and the request takes the rest.

A panel of requests of 305 px or less, in both modes, has one scroller: the card and the rows below it go by together, and of the answers only the buttons stay in view. What is asked can have the focus there too, and then the arrow keys move the whole panel. A field that gets the focus with the keys stands above the buttons.

### 11.9 Nothing yet

`start`: how to call LEMON from a conversation, with the two commands and a copy button for each. There is no button that starts work. An agent that is not connected has `Connect` in the place of its command, which opens the settings at the page of the agents; one that is not on this computer has no row; Cursor has one when no other agent is connected. While no agent is connected at all the card says so and has `Connect an agent`. Pro shows the same card in the place of its map.

## 12. Pro

Pro is the workbench of the drafts: title bar with the finder and the panel switches, file tree, centre with the tabs Map, Changes and Decisions, requests and properties at the right, timeline below, status bar. Dark is its theme until the person chooses one.

### 12.1 Panels

Tree, right panel and timeline close and open with their switches (Ctrl B, Ctrl Alt B, Ctrl J) and resize by their edges with the mouse and with the arrow keys. Their sizes are kept. Below 760 px the panels become tabs as in `small`, and the timeline stays below them, 213 high at first.

The branch in the title bar opens a menu: the folder of the project with its branch, the copies of running work with theirs (a click opens the changes of that copy, 12.7), and `Copy branch name`. LEMON never switches the branch of the person's folder.

### 12.2 File tree

The files of the project as the engine's index has them (`flow.graph` at the level `file`, whose `others: true` names the files that are no source too), in folders that open and close, with A, M or D for what changed today and is not committed yet (12.7), the agents that work on a file, and the copies of running work below. The agents are those that work on a file now, else those whose change of today is not committed; a result that LEMON applied names none, nor does a conversation that ended with a step in progress (14). At first the folders whose files use each other are open when everything fits then; otherwise, and when no file uses another, the way to what an agent works on now and to what is marked, and the way to what else changed as long as all of it fits. The filter has `All files`, `Changed files` and `Files with an agent`, the dots `Open all folders` and `Close all folders`. A changed file the index does not have stands there too, a deleted one with D, a renamed one with M. The arrows move the place of the keys, a click or Space selects, Enter and a double click open the editor. The menu of a file is the one of the drafts: `Give a task`, `Show reach`, `Change history`, `Run its checks`, `Open in editor`, `Copy path`.

`Run its checks` runs the project's own check command for the file in the project folder after the person clicked it, and shows the result in the timeline and on the map. The command is the newest check of an agent in this project that named test files, with the tests that reach this file in their place. Without one the check of the project (`docs/extension.md` 14.4) runs whole, and the menu says so. It is recorded as an event of the person. One runs at a time in a project, 10 minutes at most, and can be stopped. Of the agent's command everything is left out that chooses tests by their titles, rewrites snapshots or waits for changes; a command that cannot be read for certain gives the whole check. Of a longer command only the check runs (`docs/extension.md` 4.4), and one with something before it gives the whole check too, as it may have needed that. Time that ran out is a failure, a stop is no result at all. A file that changed while the check ran counts as changed after it, but for snapshots.

### 12.3 The map

Data: `flow.graph` (`docs/extension.md` 12). Folders are boxes with their files as rows; a frame holds the folder above them. Boxes stand in columns by the direction of use, entry points at the left, what they use to the right; folders that nothing uses and nothing is used by stand below (root files, tests, others). Grey lines join folders that use each other. The rules of the engine for clusters hold; one map, one set of numbers.

| Control            | What it does                                                                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Names, Files, Code | only folder and file names as small squares (`far`); files with their state; changed lines on sheets with the calls between them (`code`). The zoom changes the level by itself at 60% and 160%                                                                                             |
| Activity           | who works on which file now, and what waits                                                                                                                                                                                                                                                 |
| Changes            | A, M, D and the numbers of lines (12.7)                                                                                                                                                                                                                                                     |
| Reach              | for the selected file: who uses it, directly or not, with the names of the functions                                                                                                                                                                                                        |
| Checks             | which files the last checks covered, passed, failed or older than the last change. The box of the tests has the numbers of the last run, with a cross when its check failed, also with something that is no test; at an earlier time those of then, and `No result yet` without a known one |
| −, %, +, Fit       | zoom at the pointer, fit everything                                                                                                                                                                                                                                                         |

White lines are the calls between changed code: a line that was written since the day began calls a function that was changed too, in a file that has a letter. They begin in the files of the marked task, without one in those of the task whose request is open, and go with the switch `Activity`. With `Reach` they show who uses the selected file.

**Names of what is used** come from `flow.uses`: every name one file takes from another counts for the file that defines it, not for one that only passes it on, and files with tests are left out. A name stands on a white line only when all who use the file use that one name and it covers nothing; else each row says its own. White lines are drawn for functions, for classes and for names LEMON cannot tell, not for types and values. Reach has a line from every file that uses the selected one.

**Where the boxes stand.**

- Boxes are 176, 216 or 256 wide and 44 apart; the channel between two columns is 44 wide and 20 more for each line in it. A box keeps its column and its place in it while the project is on screen, also when files come and go.
- The order in a column is the one with the fewest crossing lines, then the one in which lines run straight. Folders that want nearly the same place (less than 64 apart) stand by their names. A grey line meets a box at its heading. Lines share a way only where all of them use all.
- A frame is named by the shortest end of its folder's path that no other frame has, with the whole path in its tooltip. Frames do not lie in each other, and none stands around a single box.
- `Names` of a project whose files all fit at their own size, each with its row, is the picture of `Files` with the names alone: no switch is on, and turning one on goes to `Files` with it. A larger project has a card for each folder with a square for each file, and the names of those that somebody works on.
- `Fit` goes to the level on which everything fits, and the button with the percentage to 100%. The middle of the canvas stays on the map. When the map grows, the view moves with most of its boxes. The places are kept for the last five projects.
- A file has a ring only when the person selected it or a reach starts there. A set that was taken back marks nothing, and the checks of an agent in its copy say nothing of the files of the project until its result was applied. Below 660 px the switches are signs without a word, below 440 px they have a line of their own.
- A sheet of `Code` is 408 wide; a long one shows 28 lines and a row for the rest. One that a call leads from or to begins two lines above the first name of a call, and what was changed above it is one row that opens it (`2 changed lines above`). Sheets that do not all fit begin at the upper edge of the map.
- The agents at one file stand in the order of their calls. What a conversation does and since when is its newest event of a kind that has a clip (12.5); where, its newest event that names files. An open request says where it waits: `apply` as `Apply?`, `conflict` for all agents of the Run at its file.

### 12.4 Requests and properties

`Requests` is the panel of Lite with the additional rows of the drafts (rule, changed lines) and `Finished today`. It holds the requests of every project (5.8), and its tab and the status bar count them all; the marks in the tree, on the map and on the timeline are those of the project on screen. A result or a conflict of another project is answered on its card, because the dialog of 12.8 and the comparison of 12.10 belong to the project on screen. `Properties` shows what is selected: a file (used by, functions, checks, decisions, changed by), a set of changes (instruction, reaches, checks, assumptions), a decision. The section of the names others use is called `Functions` when all of them are functions, else `Names`. The tests that import the file itself come first. For a file that a failed test leads to, `check.failed` gives the name of the test and what its runner wrote. `Finished today` is a closed row while something waits and an open list otherwise, the newest first, with the last checks of each task: `no checks` when none ran, `result unknown` when nobody told how any of them ended. A check that was not let run is none, here as in the bar at the bottom and beside a set of changes. An instruction is finished once its turn is over and every step it planned or went on with is; one that the agent did not finish (8.7) is not among them, and its track says `Stopped` in the place of the time, at an earlier time (12.9) from the moment on at which its turn was cut. One that changed, checked and committed nothing outside of such steps is told by them and not named again. A long list in the properties shows five and a row for the rest. The name of an instruction without a plan and of work that was started in the app, its own first words, takes two lines at most in the properties, because the whole of it stands below.

### 12.5 Timeline

Data: `app.events`. One track for a task (a step with an owner, or an instruction without a plan; a step in which nothing happened, because the plan gave it as done, has none), one lane for each agent in it, with the clips `Read`, `Plan`, `Edit`, `Checks`, `Run`, `Benchmark`, `Merge`, `Wait` and a tick for each recorded event. `Benchmark` is a command that measures speed, by the name of what it runs: `hyperfine`, a program, script, file or target with the word `bench` or `benchmark`, or a runner with `--bench`. Clips come from the engine's events: neighbouring events of one kind within 90 s are one clip. `Read`, `Plan` and `Edit` reach to the next clip when it begins within 90 s; the others end when they ended. When two kinds happen at once in a lane the first of these is drawn: wait, merge, checks, benchmark, edit, run, plan, read. Checks that passed and checks that failed are two clips; one that was not let run has the colour of neither. An event nobody ended ends with its conversation. Work without a step stands under its instruction, the person's edits and commits have a track of their own. The minutes at a track count from what it does now; an ended track shows when it ended, or `on main` after a merge. Below those that wait stand the running tracks: work that was started in LEMON first, the newest of it on top, then the others, the oldest first. At an earlier time what had not begun stands in the same order below them, before what had ended. A track of an instruction has the first line of it as its name, without the marks of code and its last full stop. At first the line holds about 45 minutes in a window of 1440. When everything since the first event is younger, it holds 5, 10 or 20 minutes, the shortest that has room for all of it, and grows by itself until the person zooms or moves. The wheel zooms, dragging moves, `Live` returns to now. The second tab lists the events (14.6).

- Looking something up does not cut a clip: reading between two plans or two edits, planning between two edits, and a command of less than 10 s between two of them stay on the clip as ticks. A check, a merge, a wait, a longer command, and reading that lasts longer than the 90 s begin a clip of their own.
- Every message of the person to work in a copy belongs to the track of its first instruction, and the head of that track says how the whole work stands.
- A pause holds the present minute, playing goes on from there and is live again when it reaches now. A click on a clip selects the last event of its kind up to the pointer and does not move the line of time; a click in the list of events does. While the host is away, now stands at the moment it went.
- The picture moves with the time. While an agent works it glides by half pixels; between two turns, also when a step is in progress, and at an earlier time, it goes on by whole pixels and once a second at most, as with reduced motion: a window that is left open takes next to nothing (17).
- Clips narrower than 4 px in one place are drawn as one. Only checks carry a sign, passed or failed. LEMON's own events of a Run stand over all its lanes.
- What LEMON does with the work of a Run, the time in which its result waits and the result itself stand at the step its agents worked on. When they worked on more than one, they stand at the whole work, its first instruction, whose changes they are. The request of the result names the step they were on last, where the plan shows that it waits as long as that step is not finished.

### 12.6 Finder

Ctrl K finds files, functions, tasks and commands. The commands are everything the menus have. Results are sorted by how the words match and how recently the thing was used. The functions of a file whose name matches are found too, in the order of their lines, after everything that has the word in its own name. At most 8 files, 8 functions, 5 tasks and 8 commands stand there, the group with the best match first. The commands of a file come with its name: `Show reach of …` and `Give a task on …`, the others when a word of theirs is typed too. A command that is off is left out.

### 12.7 Changes

Sets of files at the left: one for each instruction or task, and `Your own edits`; the lines in the middle, in one column or side by side; at the right the instruction, what it reaches, checks and assumptions. A reason stands beside each file when an agent gave one. The checks of a set are the newest one that began after its last change, of those whose result is known; `Result unknown` when nobody told how any of them ended, `None since this change` when none ran.

- **The sets** of a day are `sets` of `app.changes`: one for each track of the timeline (12.5) that changed something in the project's folder, with the time of its last change, its agents and the numbers of each file. The result of a Run is a set of its own (`run`) and counts from the moment it was applied. A set that was taken back whole stays in the list with the numbers 0 and 0 and does not count in the tab; of one that was taken back in part the rest is shown, and what an undo wrote is no set.
- **The lines** come from `changes.list` and `changes.file` with the scope of the set: `{ task, since }` for a track, `{ run }` for the copies of a Run. The same scope says to `revert.preview` what `Undo` takes back, so the list, the lines and the undo speak of the same edits.
- **The letters and numbers in the tree and on the map** are `files` of `app.changes`: what was changed since the day began and no commit holds yet, from the state of the last commit that held the file to now. A commit takes them away. In a folder without git they stay until the day ends.
- At an earlier time (12.9) both are asked for with `until`, and `since` is the beginning of the day the playhead stands in. What was the last commit then is read from git's own log of `HEAD`, without one from the recorded commits.
- **On screen** is the set the person chose (the result of a Run is one set, from whichever of its steps it was asked for), else the one of the task of the selected event, else the newest. A set of one file has the name of the file in the list, a larger one `3 files` until it is chosen. The files of a set stand with the newest edit first, 100 of them and more with a press; `Open all in editor` opens 20 at most. The filter stays while the project is open, one column or two while the window is.
- Three unchanged lines stand around a change, and a line is cut after 5,000 characters. `Change history` of a file goes over the 14 newest days on which it changed.
- The changes of one copy are the files of `{ run }` whose `run.parts` name its agent: the state it began with beside the text of that part.

### 12.8 Apply and undo

Both follow decision 003: a preview changes nothing, the base is checked again, and it happens once.

- **Apply** takes the result of a copy into the folder of the project (`coderun.preview`, `coderun.approve`). The dialog shows files, checks on the merged result, whether the folder changed since the copy was made, and files other work touches. Beside a file stands what its agent said before its newest change of it, in the agent's own words, and nothing when it said nothing. The button is off with the reason when a check failed or the folder changed. `Check again` puts the result into a newer copy, made from the folder as it is now, and checks it there (`coderun.recheck`). The dialog stays open and follows the work: `Checking the result on the folder as it is now…`, then the files and checks of the newer copy, or what failed with the way to the work, or that an agent repairs a result that does not pass there, or that a request of the work waits, also one of that agent, with the way to it.
- **Undo** takes back one file, one set of changes or an applied result (`revert.preview`, `revert.apply`), with the same steps. A later change on the same lines is refused with who made it, the name of its task and the ways on.
- An undo stops nobody. It is a change of the person like one in an editor: each file is looked at once more right before it is written, and an agent that wants to write a file reads it again when it is not what it knew. The engine pauses a running session first (`docs/extension.md` 13.5); the app does not.
- The agent whose changes were taken back learns of it with the answer of its next plan tool (8.5), because a step it reported as done may not be done any more.
- An undo takes back the edits that the set had when it was shown, also when the plan changes later, and stands on the track it was asked for by.
- A second press, a second window start or a repeated request applies nothing twice: the host stores the answer under `change`. When the answer to an undo was lost, the same undo is sent again as long as its preview is the same; otherwise the dialog says `The files changed. This is a new preview.`
- What an undo left out is named with the reason. A result of which nothing was checked can be applied, and the dialog says that nothing was checked.

### 12.9 Decisions and an earlier time

- `Decisions` lists what was decided, assumed and allowed (rules), each with its state, its source, where it is used and when. An open assumption can be confirmed or changed; only that makes it the person's. The open ones stand first, then what the person decided, then what the person confirmed, each the newest first; what was replaced or retired stands behind a row of its own. `Change…` begins with the words as they are and makes a new decision in the place of the old one; the two lead to each other.
- **What is allowed** is told by the lasting rules of the project alone (7.9), because the window is not told which mode a conversation is in: a row says `Allowed` when a rule covers it whole and `Asks` otherwise, for each agent, and its menu removes the rule at once. A rule of one conversation is not listed. At an earlier time nothing is said of this, since a rule that was removed leaves no trace.
- Dragging the playhead of the timeline shows the map as it was: files that existed, who worked where, checks of that minute, and at the right what changed since. `Play from here` runs forward, `Back to now` returns. Nothing in the project changes. A change that was made in a copy counts from the moment it was applied. What changed since is listed by file, with the time and the maker of its last change and the lines of all its changes since then. A decision that was replaced later is there as it was then. An instruction goes on at that moment only while its conversation was at it: once a step of the plan was taken up, the step tells of the work, and from the end of a turn to the next words of the person nothing goes on.
- Plans that were replaced or finished can be opened from the project's menu, which has the row only when there is one besides the current plan.

### 12.10 Starting work

Only here: the project's menu (`Open a folder…`, `New task…`), the menu of a file and the finder. An empty window has none of them: a call brings the first project. `Open a folder…` shows the system's own window for folders and lists the project of the one that was chosen (`app.open`), which is then on screen. The page itself names no folder to the host.

- `New task`: what should change, the agent, and where it works: `A copy` (a git worktree, `coderun.start`) or `This folder` (`session.start`). A copy needs a git repository with a commit; otherwise the choice is off and says so. The agent chosen last is chosen again, and Ctrl Enter starts. The new work is selected, by the ID the host answered, as soon as its instruction is there, unless the person went on to something else meanwhile. `Stop` of work in a copy always asks first, because the copy goes with it, and with it what a command wrote a moment ago and nobody has recorded yet. In the folder it does not ask, because the changes stay. `Show changes` opens those of the copy, and in the folder the set of the task on screen. When the agent changed nothing in that one it is the set with its last change: that of a step, or of a message that was sent to it afterwards.
- Work started here is a conversation like a called one from its first moment (`origin: "app"` of `Call`), so it appears in the map, the timeline and the requests like every other work. The agents of one Run belong together (`run` of `Call`): their events carry the first instruction of the Run, and the timeline shows one track with a lane for each agent and LEMON's merge over all of them. As soon as it is there it is selected and the panel at the right says how it stands; begun beside the changes, the tab of the map comes back. It can be stopped, and messages can be sent to it (14.7). Two agents can get the same task, each in its own copy; `two` compares the results, one is chosen or both are combined.
- **Work that cannot begin.** When no agent of a Run can start (nobody is signed in, no copy can be made, the host was ended before), there is no conversation that would show it: the host ends the Run with the reason and removes its copies, the line under the title bar says why in either mode, and what was typed is in the dialog again, unless something else was typed there since. An agent that has to repair a result and cannot begin ends nothing: the copy holds what was made, and `Try again` goes on with it (14.7). When one of two agents began, the work goes on, and its properties name the reason of the other one with `Try again`.
- It uses the sign-in of the agent's own program. LEMON has no model and no key.
- **Branches.** The copy of an agent has the branch `lemonade/<words>-<agent>`: the first three words of the task's title in small letters (24 letters at most, `run-<number>` for a title without any), then `claude` or `codex`, then the letter of the agent when both are the same one. A name that is taken gets the smallest free number behind it (`…-codex-2`). The screens show the part after `lemonade/`. An agent that gets another tool (`coderun.assign`) keeps the name of its branch.
- **Work that is checked again** (12.8) goes on in another Run, and on screen it stays the same work: one track, the same instruction, the same request with its name and its step, and in the properties the newest state. `run` of its conversations names the newest Run. The copy its agent worked in is gone by then, so its properties have no field for a message; an agent that has to work on in the newer copy begins there as a conversation of its own, with the task and what failed, and the instruction still stands once. A comparison that was open goes on with the newer versions.
- **Without checks.** Where LEMON finds no command for checks, the work in a copy goes on without them. The dialog of 12.8 says so, and the result can still be applied.
- **Work that goes on by itself.** Claude Code begins to work again when a command that it left in the background is over. Work in a copy that was finished is in work again then and cannot be applied until that turn has ended. Its result is made and checked anew when the agent changed something in that turn, and stays as it was otherwise. A turn that an error ended, or that was cut with LEMON or the computer, is work that failed: the result before it is not offered again, because it lacks what the agent did since (`docs/extension.md` section 14.4). An agent that an error stopped goes on by itself in the same way, in a copy and in the folder: its work is in work again, and finished when that turn has ended well. When that turn is cut, its own end is told, and not the error before it. An instruction that the person stopped stays `Stopped`.
- **Work that failed** after three attempts, whose agent ended with an error (a limit is reached, the account does not have the model), or whose merged result does not pass, shows in its properties (14.7) what failed, in the words of the agent where it said something, `Try again` (`coderun.retry`; for the merged result the agent that began first repairs it) and `Discard` (`coderun.reject`). The conversation that begins then knows nothing of the one before it. It gets the task and, after it, what the person wrote to that one, the first message first, and goes on with the last instruction (8.7). So does an agent that repairs a result on a newer folder. Work in the folder whose last turn was cut says `Stopped` there, with what the agent said of an error, else with how its program ended (`Claude Code exited with code 3.`), and the field for the next message goes on with it. When the computer was shut down in that turn, or the host was killed, it says `Interrupted when LEMON or the computer was shut down`, and `Go on` tells the agent to continue. Work whose agent finished the last instruction stays finished when its conversation ends, also when its program failed while it waited for the next message. It says `Finished` and nothing of its changes, because the agent itself, the person or another program can have taken them back since. `Show changes` has them. It is no request, and there is no notification of it: those are for requests and finished plans (10.5).
- **A message that did not arrive.** Its agent refused it, or its program ended before it had read it, which the host can know only some seconds after it took the message. `Claude Code did not get this message` stands under it, and its words stand in the field for the next message again, once, before what was typed there since. The field belongs to the agent and keeps what is typed at whatever step of the plan its work is on screen, and when another conversation goes on for it. LEMON gives such words to nobody by itself, not with `Try again` and not with the next message: the person sends them again or writes something else. An agent that could not begin and took no message at all is told what it was begun with once more, and then the message. The window keeps such words: in one that was opened anew since they were sent, the message stands in the list alone. Under a message that Codex has not confirmed within 15 s stands `Codex did not confirm this message, so it may or may not have it`, and for as long as that is so its words stand in the field as well. When Codex confirms it after all, that line goes and the words leave the field, unless the person changed them there. When the person sends another message before Codex has begun with the first one, LEMON starts Codex again and goes on in the same conversation with the new message alone, so nothing is done twice; Codex did not get the first one then. `Try again` ends the conversation before it first, in the copy of the agent or at the merged result, so nothing works beside the new one.
- **Two versions** of a file (7.14) stand beside each other in a tab of the centre with the name of the file. It comes with the open card of a request of the kind `conflict`, and from the finder as long as such a request waits; its cross closes it. A place is where both changed the same lines. One column is the project as it was when the copies were made (`main now`), one is each version. The rows: the code of each place, one line of it with the rest in the tooltip; each example with what each version answers, yellow where they differ, because that is what waits for the person; the checks; what each agent assumed in the Run; attempts; time. The bar above has the path, the function and `Conflict 1 of 2`; up and down go through the files, and one that is decided shows the choice.

### 12.11 Status bar

Host connected or not, the last checks and their time, running tasks, waiting requests, tokens of today. The last checks are the newest ones with a known result in the folder of the project and LEMON's own of a merged result, not those of an agent in its copy. At an earlier time (12.9) everything here is of that time. On a system that refuses Chromium's sandbox it says so (decision 005). Checks and tokens of another day name the day, and tokens are left out at 0 and in a narrow window. `Host stopped` stands there when the host was away for 5 s. What does not fit a very narrow bar is left out whole, never cut.

## 13. First setup

- A window of 1120 × 700, two steps: mode, agents. The look follows the mode that is chosen. Brightness can be set by hand.
- The agents step shows each agent with version, sign-in and the files that change (4.1, 4.2). An agent that is not installed or signed out has the button of the drafts (`How to install`, `Sign in`) and is not selected; one whose sign-in is not known is. Its files are folded, and what is wrong with one is seen without unfolding. `Check again` stands in the heading while an agent is missing or signed out. LEMON looks again by itself for 10 minutes after a sign-in began.
- `Connect and open` writes the files and opens LEMON. A file that could not be written is named with the reason; the others stay connected. `Later` opens LEMON without connecting; the settings and the empty screen offer it again. After a file that failed the buttons are `Try again` and `Open LEMON`. What could not be written stands between the page and the buttons and is always in view; below 1060 px, where the steps stand above the page and the window scrolls as a whole, it is scrolled to. Below 600 px the two modes stand below each other.
- It appears when `<root>/app/settings.json` has no finished setup. When a call started the app, the conversation that called waits and is on screen right after the setup.
- Nothing asks for a project.

## 14. Screens the first drafts did not have

Made of the same parts and in the same tone. They are drawn in `docs/design/app/` like the others; its README names the address of each.

**A notice** is one line of 36 px under the title bar about the window or a conversation, with what to do. It moves the content down, takes two or more lines in a narrow window, and is never yellow: yellow means only that an agent waits for an answer. One stands at a time, the first of these that is true: the host is away; what the host says of its records (16.1); something the person asked for that was not done; a hook that has to be trusted; a new conversation in the same terminal; a plan that nobody started; a conversation that ended. The cross closes the last five, for as long as the window is open; a new end, a plan that was sent again, and a trust that was there and is needed again, is a new line. That the host cannot write stays as long as it is so. A kept store is told once: its line has a button that shows the file in its folder and a cross that closes it for good. They are also gone when the conversation goes on, and an end says nothing once another conversation of the project was called after it. During the setup only the first is shown.

**While the host is away** the last state stays without colour, nothing that would change something can be clicked, `Live` is gone, and the status bar says `Connecting…` or `Host stopped`.

**When a conversation has ended** with steps in progress, they stand still: `Stopped` on the block and on the track, the clip ends, and the file loses the mark of the agent. The steps of other conversations go on.

|       | Screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Where        |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 14.1  | **Connection lost.** The notice says `Reconnecting…`; after 5 s `LEMON's background program stopped`, the time of what is shown and `Start again`. A host that does not start says why in its own sentence, and below it nothing is shown that nobody knows: neither that there is nothing to answer nor how to call                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | both         |
| 14.2  | **Conversation ended**, new conversation, call again (5.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | both         |
| 14.3  | **Versions do not fit:** which part is older and what to do (install the newer app). The card takes the place of the whole content, also in the setup, and the title bar of Pro has no search and no buttons for panels then. For an older host with work of its own it says that LEMON goes on when that work is over; for one that was asked to end and stays it says so, and how to end its process. Both have `Start again`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | both         |
| 14.4  | **Settings** with the pages General (mode, language, brightness, notifications, waiting time for Codex, editor), Agents (connect, disconnect, trust, sign in, files), Rules (per project), Records (where data is, how much, `Empty` for one project or all) and About (versions, licenses) . It is a dialog the page fills; a question that opens over it is answered first. `Ctrl ,` opens and closes it. The rules begin with the project on screen and do not change it. `Empty` has the focus on `Cancel`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | both         |
| 14.5  | **Codex has to trust the hook** (4.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | both         |
| 14.6  | **Events:** the list of recorded events with time, agent, kind and text, filter by agent and kind, a click moves the playhead; the row at the playhead is marked. A command that waits stands there as it runs, a file the person refused with its path, a decision in its own words, a finished task of the plan with its name. A command in which a failed test can be the one of its check or of another part (`npm test && npm run e2e`, `npm test; npm run lint`) stands there as failed with all of these parts in its text and the numbers of all of them, and of no test that stands before them, and so does one that prints for an earlier check an exit code other than 0 (`npm test; echo "exit $?"; npx tsc --noEmit`; `docs/extension.md` 4.4). Where that code can be the one of what ran before the check in its statement (`git pull && npm test; echo "exit $?"; npm run lint`), nobody knows how they ended. Where a file that the command shows can have said it, or a part ran only because another one had failed, the check stands there alone and nobody knows how it ended. What passed before the last check of a command is not told: that check stands there alone. What an agent read, wrote or ran without success says so at the end of its row: `failed`, or `denied` when it was not let through. A check whose tests all passed can fail too, as when the coverage is too low: then `failed` stands behind their number. A check that is over and whose end nobody told says `result unknown` there, behind the numbers of its tests when they are known, and at the pointer on its track | Pro          |
| 14.7  | **Work started in the app:** state, the messages with all their lines, also those that were written at a step of the plan (in the folder, where each message has a track of its own, those of the whole conversation; of one that began in the place of another also those that LEMON gave it, 12.10), a field for the next one, `Stop`; when it failed what 12.10 says. Work that began on an earlier day has its messages from the first one. At a step that more than one conversation worked on it is the work of the clip that was chosen, and with the step itself that in a copy; a clip of a conversation that was called shows the changes of the step. A clip of an earlier conversation of an agent, in whose place a new one goes on, shows that agent. Until the state of a copy is known the panel names the agent alone, its buttons cannot be pressed and there is no field. What is on screen stays there until something is selected again, also when other work begins at the step or a new conversation goes on for its agent; so do the changes of a step when work that was started in the app begins there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Pro          |
| 14.8  | **Map: names, checks.** The properties of a file that a failed test leads to show what the test said (`check.failed`) and `Run its checks`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Pro          |
| 14.9  | A folder without git, an empty folder, a very large repository (index in progress, clusters), very long names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Pro and Lite |
| 14.10 | A request that waits in the agent itself (7.6), one that Cursor has to allow (7.7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | both         |
| 14.11 | **A plan that nobody started** before the turn of its agent ended (7.5): the notice names the agent that made the plan, or the last one called when that conversation is over, and has the words to type there, in a narrow window too. While an agent of the project works, or the plan is asked about again, it is not there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | both         |

## 15. Quality of the screens

### 15.1 Words

- English and Korean, the language of the system at first, changed in the settings. Agents get English.
- Short, in the tone of a product's own documents: names of functions and facts. No slogans, no exaggeration, no dash as a pause and no middle dot between things. A button says what it does.
- The two modes are `Lite` and `Pro` in both languages. Themes are `Light` and `Dark`: `밝은 화면` and `어두운 화면` in a Korean sentence, `밝게` and `어둡게` on a button. Every time of day is written in 24 hours (`14:31`).
- The texts of the window have the marks of a printed text: `LEMON’s`, `“a quoted name”`. A log, a terminal and what an agent reads have the plain ones.
- The name on screen and the logo are read from one place, `ui/base/product.ts`.
- A text of the window names a task, an instruction and a change by its name, its agent and its time. The engine numbers them, and no such number (`#14`) is on screen: nobody could look it up.
- Every text is a pair `[English, Korean]` in `ui/l10n/`. `scripts/check-l10n.mjs` checks that both exist, have the same places to fill, and follow the rules above. Sentences of the host carry a code and are translated in the same folder.

### 15.2 Look

Fonts: Pretendard for the interface, JetBrains Mono for code, from the package itself. The words Lite (Roboto Serif Italic 100) and Pro (Inter 600) are drawn from their outlines. Colours are the variables of the drafts and mean what `docs/design/app/README.md` says; no other value stands in a component. Yellow is used for one thing: something waits for the person.

### 15.3 Measured

- Text 4.5:1 or better against its background, icons and borders that carry meaning 3:1 or better, in both themes and both modes.
- No text cut without a way to read it, nothing covered, nothing overlapping, from 480 × 640 to 2560 × 1440, at 100% to 200%, in both languages, with names of 80 characters.
- State is never shown by colour alone.

### 15.4 Keyboard and screen reader

- Every function works with the keyboard. The focus is visible: a ring of 2 px with 3:1 around the control or the entry the keys are at. It is seen whole: it is drawn over what reaches the edge of the control, inside of the window, and the words at the pointer stand clear of it. A list, a tree or the map has it itself only while no entry is marked, and a dialog that opens has the focus and shows no ring until the first Tab. A dialog that begins at one of its buttons shows the ring there at once when the keys opened it, because Enter presses that button. Tab goes through the regions, F6 between them, the arrow keys inside a list, the map and the timeline. Escape closes the topmost layer. A dialog keeps the focus and gives it back.
- On the map the arrow keys follow the lines, Enter opens a block. Single keys do nothing while a text field has the focus or an input method composes.
- Where a row of a list or a tree cuts a text, its tooltip shows the whole after 450 ms, at the pointer and for the row the keys rest on.
- The focus that a menu or a dialog gives back has its ring and its tooltip only when the keys were used last. After a press of the pointer it is there without them.
- `Ctrl Shift M` changes between Lite and Pro everywhere outside the first setup, also over the open settings, and not over a dialog that asks for something. In Pro `Ctrl 1`, `Ctrl 2` and `Ctrl 3` go to the map, the changes and the decisions. In a list of code Shift ↑ and Shift ↓ select lines and `Ctrl C` copies them, on the map of the code Escape selects nothing, and on the edge of a panel Enter gives it its first size. On macOS every key that is written with Ctrl here is Cmd, in what it does and in what the window says of it.
- Alt A and Alt D answer the open request only when it is on screen.
- Each block, card, row and button has a name and a state for screen readers (`Warn over limit, in progress, 60 percent, Claude Code`). A new request, an answer and a finished step are announced once, politely.
- Reduced motion of the system turns every movement off. Ctrl + and Ctrl − zoom the interface from 80% to 200%, Ctrl 0 resets it; the window keeps the size (`zoom` of its settings) and Electron applies it.

## 16. Stability

### 16.1 Nothing lost, nothing twice

- What was read of a transcript is stored in the same transaction as the place it was read to. After any process was killed at any moment, reading goes on from there.
- A fact that several channels report is one event (`docs/extension.md` 3.3).
- An answer that changes something is stored under its `change`; asking again returns it.
- Settings of the window are written with a temporary name and a rename.
- On Windows another program, a virus scanner for example, can hold a file for a moment. Such a file is tried again, for up to 0.5 s where a person waits and 3 s for an installation, and is never taken for a missing one. A temporary file that an installation left is removed once it is 10 minutes old.
- The store is SQLite in WAL mode with foreign keys on; a store that cannot be read is kept beside the new one as `journal.sqlite.damaged-<ms>`, with its bytes and its WAL as they were, also a second one, which always has the later number, and the window says so with its place. The records in the settings count the kept files, and emptying the last project deletes them. `ledger.sqlite3`, in which the app keeps nothing, is put aside the same way.
- While the host cannot write, on a full disk for example, what is on screen stays, an action that has to be stored is refused with the reason, and the window says so (14). The host looks once a second whether it can write again: first at the free space that the system names, then with a file of 4 MiB that has no name and leaves nothing. After one that did not fit, or that could not even be made, it writes no other for 5 s, because a quota shows in no free space.

### 16.2 What is killed, and what then

| Killed   | Then                                                                                                                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| window   | waiting hooks end within 1 s; the host ends after 10 s or goes on with work started in the app; the next window shows the same state                                                                                                                 |
| host     | the window starts it again, at once the first time, then after 1, 2 and 5 s; after five failures within a minute it shows 14.1. The window attaches (3.2) to the next host as soon as that answers, so what an agent asks from then on is shown here |
| agent    | the conversation is shown as ended; its requests close                                                                                                                                                                                               |
| hook     | the agent's own question decides                                                                                                                                                                                                                     |
| computer | as for the host: nothing stored is lost, a write that was cut off is finished or taken back (`docs/extension.md` 13.5, 14.5)                                                                                                                         |

On Windows what a host started ends with it, also what it had just begun: its agents, a check that runs, a program that it asks something. A git finishes, so that it leaves no lock in the repository, and what a check left running when it was over goes on. Once 31 checks of one host have left something running, what that host begins afterwards ends with it only when it is stopped, not when it is killed: Windows nests its jobs only so deep.

### 16.3 One of each

One host per `<root>` (its lock), one window per user (the single-instance lock, taken before anything else). Ten calls within a second, or two starts at the same moment, end with one of each and every call in the window. A program that is started while the window closes starts again when the closing one is gone, and the window it opens shows the last call that came meanwhile. Who ends LEMON after that call, with `--quit` for example, ends it for good. Chromium makes the single-instance lock in two steps, so one program takes it after the other: the one that is about to holds the file `<root>/app/starting` locked, the next one waits for it up to 5 s, and the system gives the lock of a program back when it ends, however it ends. Where something else stands at that place it is left alone, and every program holds `<root>/app/starting-2` instead.

### 16.4 What went wrong

`<root>/logs/window.log` has what the window's program says of a failure, `<root>/logs/host.log` what a host with `--window on` says: a line with the time and the sentence. A crash of either stands there too, with its place in the code. The host opens its file itself, because it runs without streams (3.1). A file that has grown to 1 MB becomes `window.old.log` or `host.old.log`, in the place of the one before, and a new one begins, also while the program runs. A sentence that comes again within a minute is counted and not written again.

A log has no text of a conversation, no answer of the person, no secret and no environment. When it cannot be written, everything goes on without it. A sentence on screen that points to one names the file: `Details are in host.log.` The records in the settings show the folder (14.4), and emptying the last project empties the logs.

## 17. Speed

| What                                                 | At most                              | How it is measured                                                                                                                             |
| ---------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| hook of an uncalled conversation, any event          | 50 ms p95                            | 200 runs each, from start to end of the process, on the installed host                                                                         |
| permission hook with the app closed                  | 200 ms p95                           | 100 runs                                                                                                                                       |
| hook that only reports                               | 50 ms p95                            | 200 runs                                                                                                                                       |
| call to the first frame with the conversation        | 1 s median open, 5 s median closed   | 10 each, from the Enter key to a frame of the window                                                                                           |
| action of an agent to the screen                     | 1 s median, 2 s most                 | 20 or more per agent in a real conversation, from the time the agent wrote to the first frame that shows it                                    |
| a file changed by a command                          | 3.5 s most                           | the same, apart                                                                                                                                |
| an answer in the terminal to a closed card           | 1 s                                  | from the record in the transcript                                                                                                              |
| map of a repository of 10,000 files after one change | 2 s                                  | 10 changes                                                                                                                                     |
| moving and zooming with 200 steps and 50,000 events  | 33 ms p95 per frame                  | 10 s of each on the packaged app, the middle one of three rounds                                                                               |
| an idle hour                                         | 2% CPU on average, no growing memory | host, main process and renderer together, one sample every 10 s; the line through the memory of the second half rises by at most 1% in an hour |

On Windows a start alone takes its time: an empty program took 40 ms at the median and 47 to 51 ms at p95 on the PC of the project (Windows 10 with two virus scanners). The owner of the project decided on 2026-12-28 that a hook may take more than 50 ms there. The two rows of 50 ms are therefore read there beside an empty program measured in turn: what the hook adds to it is at most 15 ms at the median and 25 ms at p95, and the empty program itself takes at most 50 ms at the median, because a slower computer says nothing about the hooks.

`scripts/measure.mjs` runs what a script can run and writes machine, runs, median, p95 and maximum to a file. With less than the table asks for (fewer runs, an idle time below an hour, a debug host) it says so and passes nothing. What only a real conversation can give stands in the file as a list of its own.

### 17.1 How it stays quick

The hook program does nothing before its `stat`, opens no database and loads no configuration. The host reads transcripts by offset, answers from memory where a view asks often, and never holds the journal's lock while it runs git or reads a project. The window's own program collects what it holds no more every ten minutes, when nothing came from the host or the person for a minute: its beats leave a little behind each second, which would otherwise stay until its heap is full, for many hours of rest.

### 17.2 Where time goes on the way to the screen

Agent writes (0–300 ms) → reader (every 200 ms) → store (10 ms) → `journal.wait` wakes → `app.state` (20 ms) → React (one frame).

### 17.3 Index

The index of a project is refreshed from the files that changed: those of the agents' edits at once, others by a look at the project every 2 s while it is on screen, and every 30 s otherwise (`docs/extension.md` 12.5).

## 18. Packages

### 18.1 What is built

`node scripts/package.mjs` builds for the system it runs on, and on Linux with `--target windows-x64` also for Windows, from the lock files. Electron for the other system comes from the cache of `@electron/get`, checked against the checksums of the package `electron`; nothing else is downloaded:

| System                       | File                                                        | Installed to                                     |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------ |
| Linux x64                    | `out/lemonade-<version>-linux-x64.tar.gz` with `install.sh` | `~/.local/opt/lemonade`                          |
| Windows x64                  | `out/lemonade-<version>-windows-x64-setup.exe`              | `%LOCALAPPDATA%\Programs\lemonade`               |
| macOS arm64 or x64, on a Mac | `out/lemonade-<version>-macos-<arch>.dmg`                   | `/Applications` or `~/Applications`, by dragging |

Each file has a `.sha256` beside it. Each package holds the window, the host, `lemonade-build.json` (commit, versions, SHA-256 of the programs), `THIRD-PARTY-NOTICES.txt` for npm packages, Rust crates, Electron, Chromium and the fonts, and the guide for who installs it, `INSTALL.md` in English and `INSTALL.ko.md` in Korean. Two builds of one commit give the same file on Linux and for Windows: every file and archive has the time of the commit. `node scripts/package/check.mjs` compares a package with its `lemonade-build.json`, starts it and removes it again (`verify.mjs --only=package`).

### 18.2 Linux

`install.sh` copies the folder, writes `~/.local/share/applications/lemonade.desktop` (name LEMON, `StartupWMClass=lemonade`) and the icons under `~/.local/share/icons/hicolor`, and says how to start. No administrator is needed. The launcher decides about Chromium's sandbox as decision 005 says. An installed version is replaced in one step: the new folder is made beside it, then the names change. It checks the SHA-256 of every file before it changes anything and notes which folders it made. It needs glibc 2.34.

### 18.3 Windows

One setup program per user: a small program with the archive attached. It shows one small window of the system with the progress, checks the archive's SHA-256, unpacks it, makes the Start menu entry (with the App User Model ID and the class for clicks that Windows wants for notifications) and the entry in the list of installed apps (`HKCU\…\Uninstall\lemonade`), and starts LEMON. No administrator is needed. The program is not signed, and `docs/install.md` says what Windows asks because of that. It speaks English or Korean, has `--quiet` with an exit code for each kind of failure, and `uninstall.exe` is the same program without the archive. Its window has a check box for the records, which is ticked at first only when the program was started with `--with-data`. The programs carry LEMON's name, version and maker, and the window and the setup program its icon. The host has none: Windows takes 4 to 7 ms longer to start a console program that has an icon, and every hook is such a start (17).

### 18.4 Removing

`uninstall.sh`, or the list of installed apps on Windows. It asks a running LEMON (`lemonade-app --quit`) and its host to stop, disconnects every agent (`lemonade-app --disconnect`, without a window), removes the entry, the icons, the program folder and, on Windows, what the registry holds of its notifications, and says where the records are. `--with-data` (a check box in the window on Windows) removes `<root>` too, and in it only what LEMON writes. Windows keeps the file of a program that runs: when a conversation is still open, the host that is its MCP server stays below `<root>/bin`, everything else goes, and the window names the file. A settings file that could not be cleaned is named, and the rest is removed. After it no settings file of an agent names lemonade, and Codex holds no trust for its hooks (4.5).

### 18.5 macOS

The same script makes the app bundle and the image on a Mac. `docs/install.md` has the commands to type there and what to check. It is not signed; the document says how to open it.

## 19. The agents' desktop apps

The Code tab of the Claude desktop app runs Claude Code on this computer with the same settings files, and Codex in the ChatGPT desktop app reads the same `$CODEX_HOME`. Calling and answering are the same as in a terminal. What a script can check without the person's app windows is checked with the programs those apps start (E13). For the rest `docs/desktop-apps.md` has, for each app and system, the clicks in order and what has to appear after each. Web conversations and cloud sessions cannot open a program on this computer; the document says so.

## 20. Tests and evidence

### 20.1 In `scripts/verify.mjs`

Format, types, lint, unit tests (Rust and vitest), builds, integration tests of the host (`tests/ext`, `tests/app`), window tests with the real Electron program (`tests/e2e`), the package and a smoke test of it. No test calls a model or the network. Agents are played by recorded payloads and transcripts and by the stand-in agent of the host.

### 20.2 With real agents

Only the coordinator runs them, in new folders under a temporary place, with the settings compared before and after. The harness (a real terminal of the agent, driven by a script) and its records stay on this computer: transcripts name the account.

### 20.3 Pictures

The day that the drafts show is `docs/design/app/data.js`, and `tests/ui/sample.ts` tells it as the host would. `node scripts/gallery.mjs` opens the app's own window at the size of the draft with a host program that answers from this sample, and places both pictures side by side. The states that the sample does not hold, such as the first setup, a lost connection or an empty folder, are taken with the real host. Product code names nothing of the sample, and a test looks for its names in every source. Only the two small pictures of the first setup (`ui/setup/picture/`) show a part of that day, and they run nothing.

### 20.4 Demonstration

A small project nobody has seen, a plan of eight or more steps, Claude Code and Codex called into the same window, a change of the plan, an allowed and a denied request, a question, an application and an undo, in Lite and in Pro. A Korean report and a video.

## 21. What the experiments showed

2026-12-25, on a laptop (Ubuntu 26.04, GNOME Shell 50.1 on Wayland) and a desktop (Windows 10 22H2, a user without administrator rights), Electron 45.7.0. Claude Code 2.1.358 and codex-cli 0.180.0 (on Windows 0.174.0) in a real terminal played by a script; cursor-agent 2026.12.15. Where a model was needed to make a call, a stand-in with a fixed script or `claude-haiku-5-5` made it.

|     | Question                                                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | bring a running window forward                                                  | GNOME on Wayland ignores `focus()`, `show()`, `app.focus({ steal })`, `moveTop()`, flashing, on-top and minimize with restore (3 of 3 each); it shows its own notification. `hide()` and `show()` 30 ms later brings it forward with the focus 6 of 6, onto the active workspace; the place changes, a maximized window stays so. A minimized one needs `restore()` first. A click on a notification brings no token either, so the same way is used there. Under XWayland `focus()` works. The first window of a start gets the focus. Windows: when the foreground is locked, `focus()`, `show()`, on-top, `hide()` with `show()` and a helper's `SetForegroundWindow` all fail (0 of 4 each) while `isFocused()` says true; with one empty input before it the helper gets it 4 of 4 (62 to 167 ms). The packaged app, called with real keys from a console: behind another window 5 of 5 in front (168 to 924 ms after Enter), minimized 3 of 3 (121 to 154 ms), closed 3 of 3 (1.7 s). From the notification centre only the clicked program gets the foreground, 261 ms after the click; with LEMON closed Windows starts it, and the project of the request is there after 1.8 s. Not tried: a terminal that runs as administrator |
| E2  | what an agent passes on                                                         | Claude Code and Codex pass everything they were started with, `ELECTRON_RUN_AS_NODE` and `NODE_OPTIONS` included. With the first no window appears (exit 9), with a `--require` in the second none either (exit 1). Claude Code adds its messaging socket and token. Hence the list of 5.6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| E3  | hooks in the user's settings                                                    | They work, also in a conversation that was open before they were added (5 s later). `UserPromptExpansion` comes about 27 ms after `UserPromptSubmit` with `command_args`. A subagent's request comes with `agent_id` and `agent_type`, also after the main turn ended. `/compact`: `SessionStart` `compact` with the same ID. `/clear`: `SessionEnd` `clear`, 54 ms later `SessionStart` `clear` with a new ID. `/resume`: `resume` for both. `/exit`: `prompt_input_exit`; killed: `other`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| E4  | `ExitPlanMode` and questions by a hook                                          | Works both ways. Only these two need `updatedInput` with an allow. With every other tool it does harm: Claude Code checks an input that a hook returns like a new one and then refuses protected files (`.vscode/`, `.mcp.json`, `.claude/`), a path behind a link, a rule that says `ask` and the removal of the working folder, although the person allowed it; without it all 20 kinds that were tried ran, in the terminal (2.1.358) and in the program of the desktop app (2.1.353). A tool that an MCP server marks with `anthropic/requiresUserInteraction` cannot be allowed by a hook. After an approval the mode is `default`. The agent follows a denial's reason when the text of the call told it that the window speaks for the person (5.4). A terminal answer does not end the hook; Esc does within 70 ms. A hook answered after 11 minutes was accepted                                                                                                                                                                                                                                                                                                                                                                 |
| E5  | requests by permission mode                                                     | `default`: writes, edits, commands, network, deletes, files outside, MCP, web search. `acceptEdits`: network, files outside, MCP. `auto`: none. `dontAsk`: none, everything is denied. `plan`: the plan's file, the plan, questions. `bypassPermissions` was not tried                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| E6  | Windows without Git Bash, a path with spaces                                    | Exec form runs no shell: the hook and the MCP server are children of `claude.exe` itself, also with spaces and Korean letters in the paths, where `bash` on the PATH is that of WSL. Codex runs the line `commandWindows` with `pwsh -NoProfile -Command`. Calls, answers, denials with a reason and "in the terminal" worked with both agents in the packaged app                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| E7  | Codex's shared daemon                                                           | Works with 0.180.0; a terminal starts it by default, but not with a `-c` option. The hook is asked first, and while it waits neither the terminal nor the daemon's clients see the request; after it both do, and the first answer counts. Hence 7.1: the hook steps aside. A question of Codex's own is closed in the terminal by the answer of another client, one message can answer several, a second answer is one more message for the agent, and after the turn the terminal takes its question away. A second, short thread that makes the title appears in the list and cannot be resumed. The socket path is a link: resolve it before connecting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| E8  | where Codex reads skills                                                        | `$CODEX_HOME/skills/lemon/SKILL.md` and `~/.agents/skills/lemon/SKILL.md` both. The hook's `prompt` holds `$lemon app …` as typed. The ChatGPT desktop app: 19                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E9  | Cursor                                                                          | `/lemon app …` reaches `beforeSubmitPrompt` as typed when `/lemon` exists as a user skill or a project command. An allow of a hook is not enough: Cursor still asks. A deny works and its message reaches the agent. Hooks and skills are always read from `~/.cursor`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| E10 | a long command allowed in the terminal                                          | The transcript gets `call-started` with the call's ID about 0.1 s after a call is allowed, by anyone, and never for a denied one. The card closes then, not at the end of the command. The line can stand before the one with the call itself. Codex writes the call before it asks and the item when the command is over (`completed`, `failed`, `declined`); a denial by a hook leaves only the output `Rejected("…")`, and Esc `aborted by user` with `turn_aborted`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| E11 | connecting without a folder                                                     | A server in the user's scope that lists no tools and later sends `list_changed` is listed again within 11 ms, and its tool is used in the same turn. A server added while a conversation is open does not start in it; it does after `/clear` or a new start, hence the command of 8.5. The server's parent process is the one of the hooks. Codex ignores `list_changed`. Moved settings folders: 4.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| E12 | trust of Codex's hooks                                                          | Kept per place in the file. Removing a group in front of ours makes Codex ask again, and ours does not run until then; putting it back restores the trust. A group behind changes nothing. The hash of 4.5 matched all 50 records of eight settings folders, with and without matcher, status line and timeout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E13 | the programs of the two desktop apps                                            | Claude Code 2.1.353 of the Claude app and `codex app-server` 0.171.0-alpha.13 of the ChatGPT app, over the pipes and with the arguments of the apps: calling, the plan, allowing and denying in the window work as in a terminal. Claude Code asks the app and the hook at the same moment, and what is answered first takes the other back. Codex asks the hook first and the app only when the hook steps aside. In the ChatGPT app a skill is picked with `@` and the prompt holds `[$lemon](<path>) app …`. The Codex of the app runs no hook before its trust either                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| P1  | our tools in the modes `plan` and `dontAsk`                                     | `plan` asks about them; a hook's allow is accepted. `dontAsk` denies them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| P2  | `permissions.allow: ["mcp__lemonade"]`; a skill with `disable-model-invocation` | In `dontAsk` the tools run with the entry; `plan` still asks. The hidden skill still brings `/lemon app` to the hook, and the hook's text reaches the agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| C7  | Codex: our tools, Esc                                                           | With `default_tools_approval_mode = "approve"` our tools run without a question. Esc while a hook waits ends the turn at once and sends `Interrupt`. When the hook ends without an answer the terminal asks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| C8  | Codex: leaving a conversation                                                   | `/quit` sends `SessionEnd` within 1 s, in the daemon 60 s later. After `/new` (which first asks where to run) and `/clear` it comes 60 to 67 s later, with and without the daemon, reason `other`. The new conversation sends `SessionStart` with its first prompt, `startup` after `/new` and `clear` after `/clear`. Two conversations of one daemon have the same parent process. The daemon ends a conversation 60 s after its last client has left it, and LEMON is a client (measured with 0.180.0 on 2026-12-27)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## 22. The source

### 22.1 Where things are

```text
host/       the engine and the app's part of it: src/app (window, state, calls), src/hook, src/plan
shared/     types of the protocol and pure functions used by desktop/ and ui/
desktop/    main process: host link, window, calls, notifications, connect/, editor
ui/         renderer: base (parts, icons, theme, product), l10n, state, lite, pro, setup, common
texts/      guide, skills and the Cursor rule: part of the host program and of the window's package
tests/ext   tests of the engine; tests/app of calling, answering, plans; tests/e2e of the window
scripts/    verify, package, measure, notices, checks
```

### 22.2 What came from the extension, and what went

The repository began as a copy of LEMON at 1e1ff9cb. The original stays there and in this repository's history.

- Moved: the types (`extension/src/shared`), Connect, installing and starting the host, the calculations behind map, timeline, changes and risk, the Korean sentences of the host.
- Removed: everything else of `extension/`, the VS Code packages, `scripts/package-extension.mjs` and the checks for the Marketplace, the extension's steps of `scripts/verify.mjs`, the pictures and the guide in the two READMEs and `docs/media/`.
- Replaced: the alpha screens in `ui/` and the parts of `desktop/` for other computers. The host's blueprint functions and their protocol tests stay.
- `docs/extension.md` keeps its name and numbers. Sections 6, 19, 20, 23 and 24 are about VS Code only and are empty here with a line that says where they are.

### 22.3 Tests that went

`docs/removed-tests.md` lists every removed test file with what covers its behaviour now, or why nothing has to. It belongs to the history that holds those files: a published copy without that history has neither.

## 23. Order of the work

1. This contract, the design, the moved and renamed source, all kept tests green.
2. Host: `app.*`, calls, hook program, lifetime. Host: requests of hooks, questions, plans. Host: plan store and tools. Main process: start, lease, coming forward, notifications, Connect. Parts, theme and words of the renderer.
3. Lite: map, requests, narrow, empty, ended.
4. Pro: panels, tree, map, code, reach; changes, decisions, apply, undo, earlier time; starting work; timeline, events, finder. First setup, settings, the screens of 14.
5. Packages, stability, speed, demonstration, audit, full check.

A part is taken over when it passes its checks and the coordinator has opened the app and compared it with the drafts.
