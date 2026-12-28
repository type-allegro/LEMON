<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/lemon-logo-dark.svg" />
    <img src="docs/media/lemon-logo-light.svg" alt="LEMON" height="72" />
  </picture>
</p>

<p align="center">
  Type <code>/lemon app</code> in Claude Code or <code>$lemon app</code> in Codex,<br />
  and a window opens with the plan of that conversation.<br />
  Follow each step as it happens, and answer the agent's requests right there.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#using-lemon">Using LEMON</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/install.md">Guide</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <img alt="Version 0.1.0 beta" src="https://img.shields.io/badge/version-0.1.0--beta-F6D53F?labelColor=24221a" />
  <img alt="Works with Claude Code, Codex and Cursor" src="https://img.shields.io/badge/works_with-Claude_Code_%7C_Codex_%7C_Cursor-F6D53F?labelColor=24221a" />
  <img alt="Linux and Windows, x64" src="https://img.shields.io/badge/platform-Linux_%7C_Windows-F6D53F?labelColor=24221a" />
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-F6D53F?labelColor=24221a" />
</p>

<p align="center">
  <img src="docs/media/overview.gif" alt="A task typed after /lemon app in Claude Code opens the LEMON window with a plan of four features and six steps. An install command is denied with a reason, the task is changed in the terminal and the plan changes with it, Codex joins the same plan, and Pro shows the code of the next edit." />
</p>

<p align="center">
  <sub>Real Claude Code and Codex sessions on a small example project. Waiting time is cut, and some parts are sped up.</sub>
</p>

LEMON is a desktop app for Linux and Windows. It works with Claude Code, Codex and Cursor. The agents keep using the logins they already have, so LEMON asks for no API key and no account.

There is also an extension, [LEMON for VS Code](https://github.com/type-allegro/LEMON-VSCode). The app and the extension are separate programs, and each keeps its own records.

## Why LEMON

An agent writes its plan into the terminal, and a minute later the plan has scrolled away. What stays is output. You cannot see which step the agent is on, what is left, or what it dropped on the way, and a question can wait in a tab you are not looking at. With two agents on one project, you have two terminals and no common plan.

LEMON keeps the plan in a window of its own and marks where each agent is. Requests from every conversation arrive in the same place. You go on working in the terminal: the window opens when you call it, and the agents carry on when you close it.

## Install

You need Linux x64 with glibc 2.34 or later, or Windows 10 or 11 x64, and at least one of Claude Code, Codex and Cursor, installed and signed in.

1. Download the package for your system from [Releases](../../releases).

   | System      | Package                                       |
   | ----------- | --------------------------------------------- |
   | Linux x64   | `lemonade-0.1.0-beta.0-linux-x64.tar.gz`      |
   | Windows x64 | `lemonade-0.1.0-beta.0-windows-x64-setup.exe` |

   `lemonade` is the development name of LEMON, and its files and folders keep it.

2. Install it. On Windows, open the setup program and choose **Install**. The program is not signed, so Windows asks first: choose **More info**, then **Run anyway**. On Linux:

   ```sh
   tar -xzf lemonade-0.1.0-beta.0-linux-x64.tar.gz
   sh lemonade-0.1.0-beta.0-linux-x64/install.sh
   ```

3. Open LEMON from your list of apps, choose **Lite** or **Pro**, and press **Connect and open**. LEMON names every settings file it is going to change before it changes one ([which files](#what-connect-changes)).

Codex runs new hooks only after you trust them. Start Codex once and choose **Trust all**, or type `/hooks` and trust the four LEMON hooks.

## Using LEMON

### Call it from a conversation

![Typing /lemon app in Claude Code opens the window with the plan of that conversation. Typing $lemon app in Codex puts Codex on a step of its own in the same plan.](docs/media/call.gif)

Type `/lemon app` in Claude Code or Cursor, or `$lemon app` in Codex. The window opens with this conversation. A task can follow on the same line:

```text
/lemon app Warn me when a category goes over its monthly limit.
```

LEMON follows only the conversations that call it. The next one that calls joins the plan of the project, so Claude Code and Codex can work on different steps of one plan. Closing the window stops no agent. What an agent asks after that, it asks in the terminal, as it did before.

### Follow the plan

![A plan is started in the window. After a change typed in the terminal, one step is added and one is struck through, each with its reason. An opened step lists its three tasks, and the finished plan keeps what was done and what was dropped.](docs/media/plan.gif)

The agent reports its plan, and LEMON draws it as a map. Click a step to see its tasks, who works on it and since when.

| Step on the map                   | Meaning                             |
| --------------------------------- | ----------------------------------- |
| Grey                              | To do                               |
| Dark border, filled from the left | In progress, as far as it is filled |
| White with a check                | Done                                |
| Yellow                            | Waits for you                       |
| With a plus sign                  | Added on the way, with the reason   |
| Struck through                    | Dropped on the way, with the reason |

When you change the task in the terminal, the agent changes the plan, and the reason stays beside the step. The percentage is an estimate that LEMON makes from the size of the steps and their finished tasks. When it falls because the plan grew, the former value stands beside it.

### Answer requests

![A question is answered with one of its choices, and npm test is allowed for good. A request to install a package appears in the window and in the terminal at once. It is denied with a reason, and Claude Code shows that reason.](docs/media/answer.gif)

Commands, edits, questions and new plans arrive at the right side of the window. `Alt+A` allows once, `Alt+D` denies. The reason you write when you deny goes to the agent, which then looks for another way. **Always** saves a rule for this project, such as every `npm test` or every edit in one folder.

Claude Code asks in the terminal and in the window at the same time, and the first answer counts. LEMON does not change the permission settings of your agents. When its window is not in front, a notification tells you that something waits.

### Look at the code in Pro

![Pro shows the file map with the files that Claude Code and Codex are working on, the changed lines of a test with their reason, decisions with two open assumptions, arrows from every file that uses money.ts, and a replay on the timeline.](docs/media/pro.gif)

**Lite** shows the plan and the requests. **Pro** shows the same work as a workbench, and you switch between the two at the top of the window.

- **Map** arranges your folders and files by who uses whom and marks the file each agent is reading or editing. **Reach** shows everything that uses a file.
- **Changes** has the changed lines of each step and what the agent said about them.
- **Decisions** separates what you decided from what an agent assumed. An assumption stays open until you confirm or change it.
- **Timeline** goes back to any earlier minute, and the map shows the project as it was then. **Play from here** replays the work.

### Give one task to both agents

![One task is given to Claude Code and Codex. Their two versions stand side by side, the one from Codex is chosen, three files are applied after 13 checks passed, and a preview shows the lines an undo would change.](docs/media/task.gif)

**New task** starts Claude Code, Codex or both from the window. Each works in a git worktree of its own. LEMON runs the project's check, such as `npm test`, in every copy and sends a failure back to its agent, up to two times. If both agents changed the same lines, the two versions stand side by side with their checks and assumptions. You choose one, or have an agent combine them.

Your folder changes once, when you press **Apply**. The button stays off while a check fails, or when your folder has changed since the copies were made. LEMON then offers to check the result again on the folder as it is now.

**Undo** takes back one file, one set of changes or an applied result. It shows you the lines first and refuses when a later change touches the same lines.

## Supported agents

|                                    | Claude Code                              | Codex                                               | Cursor                        |
| ---------------------------------- | ---------------------------------------- | --------------------------------------------------- | ----------------------------- |
| Call                               | `/lemon app`                             | `$lemon app`                                        | `/lemon app`                  |
| Plan, map, changes, undo, timeline | Yes                                      | Yes                                                 | Yes                           |
| Allow and deny in LEMON            | Yes, at the same time as in the terminal | Yes, at the same time or first in LEMON<sup>1</sup> | Deny only, Cursor asks itself |
| Answer the agent's own questions   | Yes                                      | With Codex's shared daemon<sup>1</sup>              | No                            |
| Start a task from LEMON            | Yes                                      | Yes                                                 | No                            |

<sup>1</sup> Codex normally shares one background program between its terminals, and then it asks in both places. Started with `--no-daemon` or `-c`, it asks in LEMON first and after 60 seconds in the terminal, and its own questions stay in the terminal.

The same calls work in the Code tab of the Claude desktop app and in Codex inside the ChatGPT desktop app, because both read the same settings. [docs/desktop-apps.md](docs/desktop-apps.md) has the steps.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/how-it-works-dark.svg" />
    <img src="docs/media/how-it-works-light.svg" alt="The agents Claude Code, Codex and Cursor send their plan, their tool calls and their transcripts to lemonade-host. The host keeps the record, the requests and the copies on this computer and shows them live in the LEMON window. Your answers go back the same way." />
  </picture>
</p>

LEMON has two programs. The window is an Electron app. `lemonade-host`, written in Rust, runs behind it and does the rest: it reads the transcripts of the agents, answers their hooks, holds the requests, runs tasks in worktrees and writes the record to a SQLite file on your disk.

LEMON has no model of its own. The plan comes from the agent, which reports it through LEMON's MCP server. The rest comes from hooks, transcripts, git and your files.

When the window is closed or `lemonade-host` is not running, the hook ends within half a second, and the agent asks by itself as it did before.

These numbers were measured on a Linux laptop with an Intel i7-12700H, with builds of the last days before this version.

| Measurement                                          | Result                                                               |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| From an event to the screen, in real conversations   | median 0.20 s with Claude Code and 0.13 s with Codex, longest 0.33 s |
| From `/lemon app` to the first picture of the window | median 0.05 s when LEMON is open, 1.0 s when it is closed            |
| Hook of a conversation that did not call LEMON       | under 6 ms in 95% of calls                                           |

### What Connect changes

| Agent       | Files                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`, `~/.claude.json`, `~/.claude/skills/lemon/SKILL.md`                                                      |
| Codex       | `hooks.json`, `config.toml` and `skills/lemon/SKILL.md` in `~/.codex`                                                               |
| Cursor      | `hooks.json`, `mcp.json`, `cli-config.json` and `skills/lemon/SKILL.md` in `~/.cursor`, `.cursor/rules/lemonade.mdc` in the project |

LEMON adds its hooks, its MCP server and the skill behind `/lemon`. It keeps a copy of each file from before the first change. **Disconnect** puts that copy back. If the file has changed since, it removes only LEMON's entries.

## Your data

- Everything LEMON keeps is in one folder on your computer: `~/.local/share/lemonade` on Linux and `%LOCALAPPDATA%\lemonade` on Windows.
- LEMON sends nothing anywhere. The agents talk to their providers as they did before.
- LEMON reads no credential file and stores no API key.
- Opening a project runs no code and calls no model.

## Known limits

- LEMON is in beta. The Windows program is not signed, so Windows warns before it starts, and it does not run where Smart App Control is on.
- There is no package for macOS. The scripts for one are in the repository, but nobody has run them on a Mac.
- Cursor asks for permission itself. In LEMON you can deny one of its commands or pass it on.
- When an agent runs another command behind its tests, as in `npm test; echo done`, LEMON shows the result of the tests as unknown.
- When commands of two agents run at almost the same moment, a file that one of them wrote can be recorded for the other.
- A task in a copy needs a git repository with at least one commit. Files that git ignores, such as `node_modules`, are not in the copy.

## Uninstall

- **Linux:** `sh ~/.local/opt/lemonade/uninstall.sh`, with `--with-data` to remove your records too.
- **Windows:** Settings, Apps, Installed apps, LEMON, **Uninstall**.

Both take LEMON's entries out of the settings of your agents. [docs/install.md](docs/install.md) has the details, and what to do when something does not work.

## Development

You need Git, Node.js 24.13 or later, Rust 1.96 or later and a C compiler (on Windows, the C++ build tools of Visual Studio).

```sh
git clone https://github.com/type-allegro/LEMON.git
cd LEMON
npm ci --ignore-scripts --no-audit --no-fund
npm exec -- install-electron
npm run dev                       # builds and starts the app
node scripts/verify.mjs --fast    # format, types, lint and unit tests
node scripts/package.mjs          # builds the package for this system into out/
```

On a Linux system that refuses Chromium's sandbox, start the app with `npm start -- --no-sandbox`.

| Folder     | Contents                                                |
| ---------- | ------------------------------------------------------- |
| `desktop/` | the main process: window, calls, notifications, Connect |
| `ui/`      | the screens of Lite and Pro, in React                   |
| `host/`    | `lemonade-host`                                         |
| `setup/`   | the setup program for Windows                           |
| `shared/`  | types of the protocol                                   |
| `sdk/`     | a TypeScript SDK that reads and adds records            |

[docs/desktop.md](docs/desktop.md) is the specification of the app and [docs/extension.md](docs/extension.md) that of the engine. [docs/architecture.md](docs/architecture.md) records the main decisions, and [docs/ui.md](docs/ui.md) says how the screens are built. To report a problem, open an [issue](../../issues) with the files `window.log` and `host.log` from `logs` in the data folder. Check them for anything private first.

## License

LEMON is made by TYPE-ALLEGRO and is available under the [MIT license](LICENSE.txt). Claude Code, Codex and Cursor are products of Anthropic, OpenAI and Anysphere. LEMON is not affiliated with them.
