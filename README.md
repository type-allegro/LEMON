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
  <img alt="Linux, Windows and macOS" src="https://img.shields.io/badge/platform-Linux_%7C_Windows_%7C_macOS-F6D53F?labelColor=24221a" />
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-F6D53F?labelColor=24221a" />
</p>

<p align="center">
  <img src="docs/media/overview.gif" alt="A task typed after /lemon app in Claude Code opens the LEMON window, and its plan of four features and six steps appears on a canvas. An install command is denied with a reason. The task is changed in the terminal, and a panel lists the step that was added and the one that was removed. Codex joins the same plan, a message is sent from the window, and Pro shows the same work on a timeline." />
</p>

<p align="center">
  <sub>Real Claude Code and Codex sessions on a small example project. Waiting time is cut, and some parts are sped up.</sub>
</p>

LEMON is a desktop app for Linux, Windows and macOS. It works with Claude Code, Codex and Cursor. The agents keep using the logins they already have, so LEMON asks for no API key and no account.

There is also an extension, [LEMON for VS Code](https://github.com/type-allegro/LEMON-VSCode). The app and the extension are separate programs, and each keeps its own records.

## Why LEMON

An agent writes its plan into the terminal, and a minute later the plan has scrolled away. What stays is output. You cannot see which step the agent is on, what is left, or what it dropped on the way, and a question can wait in a tab you are not looking at. With two agents on one project, you have two terminals and no common plan.

LEMON keeps the plan in a window of its own and marks where each agent is. Requests from every conversation arrive in the same place. You send the next message, stop a conversation, commit and push from there too, so the work does not go back to a terminal. The window opens when you call it, and the agents carry on when you close it.

The video below introduces LEMON in 33 seconds.

https://github.com/user-attachments/assets/7a970208-b144-4bd8-ac7f-02c2b37c8eae

## Install

You need Linux x64 with glibc 2.34 or later, Windows 10 or 11 x64, or macOS 13 or later, and at least one of Claude Code, Codex and Cursor, installed and signed in.

1. Download the package for your system from [Releases](../../releases).

   | System                    | Package                                       |
   | ------------------------- | --------------------------------------------- |
   | Linux x64                 | `lemonade-0.1.0-beta.1-linux-x64.tar.gz`      |
   | Windows x64               | `lemonade-0.1.0-beta.1-windows-x64-setup.exe` |
   | macOS, Apple's processors | `lemonade-0.1.0-beta.1-macos-arm64.dmg`       |
   | macOS, Intel's processors | `lemonade-0.1.0-beta.1-macos-x64.dmg`         |

   `lemonade` is the development name of LEMON, and its files and folders keep it.

2. Install it. On Windows, open the setup program and choose **Install**. The program is not signed, so Windows asks first: choose **More info**, then **Run anyway**. On Linux, one line in a terminal does steps 1 and 2: it downloads the newest package, checks its SHA-256, installs it and starts LEMON.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/type-allegro/LEMON/main/get-lemon.sh | sh
   ```

   To install by hand, with the package of step 1:

   ```sh
   tar -xzf lemonade-0.1.0-beta.1-linux-x64.tar.gz
   sh lemonade-0.1.0-beta.1-linux-x64/install.sh
   ```

   On macOS, open the disk image and drag LEMON to `Applications`. The app is not signed with a certificate of Apple, so macOS refuses its first start. Close the message, open System Settings, **Privacy & Security**, and choose **Open Anyway** beside the name LEMON.

3. Open LEMON from your list of apps, choose **Lite** or **Pro**, and press **Connect and open**. LEMON names every settings file it is going to change before it changes one ([which files](#what-connect-changes)).

Codex runs new hooks only after you trust them. Start Codex once and choose **Trust all**, or type `/hooks` and trust the four LEMON hooks.

When a newer version is out, the window says so, and **Update and restart** installs it. On macOS, **Download** opens the page of the release, and you drag the new LEMON over the old one.

## Using LEMON

### Call it from a conversation

![Typing /lemon app in Claude Code opens the window with the plan of that conversation. Typing $lemon app in Codex puts Codex on a step of its own in the same plan.](docs/media/call.gif)

Type `/lemon app` in Claude Code or Cursor, or `$lemon app` in Codex. The window opens with this conversation. A task can follow on the same line:

```text
/lemon app Warn me when a category goes over its monthly limit.
```

After the first call in a project, the conversations that start there later connect by themselves and join its plan. So Claude Code and Codex can work on different steps of one plan, and the workers of an orchestration need no call of their own. **Settings**, **Agents** has a switch for each project. Closing the window stops no agent. What an agent asks after that, it asks in the terminal, as it did before.

### Follow the plan

![A plan is started in the window. After a change typed in the terminal, a panel lists the step that was added and the step that was removed, each with its reason. Cursors show the steps that Claude Code and Codex are on. An opened step lists its three tasks, and the canvas zooms in to its code and its test result.](docs/media/plan.gif)

The agent reports its plan, and Lite draws it on a canvas. Each feature is a column with its own percentage, each step is a block below it, and a cursor with the name of an agent stands on the step that agent is working on. The large number is the progress of the whole plan.

| Step on the canvas                                   | Meaning                                                  |
| ---------------------------------------------------- | -------------------------------------------------------- |
| Dashed outline                                       | To do                                                    |
| White, with a line in the colour of its agent around | In progress, with what the agent says it is doing        |
| Yellow, with a number                                | Waits for your answer to the request with that number    |
| Grey with a check                                    | Done, with the time and the number of tests that passed  |
| Red outline                                          | Stopped. Its conversation ended before the step was done |
| Dark outline                                         | Added on the way                                         |
| Hatched, with the name struck through                | Dropped on the way                                       |

Click a step to see its tasks, its agent, its times and its commands with their output. **Code changes and result** on that card zooms in to the lines the step changed and to its last check. Zoomed out, a feature becomes a list of its steps, and then a single card.

When you change the task in the terminal, the agent changes the plan, and a panel lists what was added and what was removed, each with its reason. The percentage is an estimate that LEMON makes from the size of the steps and their finished tasks. When it falls because the plan grew, the former value stands beside it.

### Answer requests

![A question is answered with one of its choices, and npm test is allowed for good. A request to install a package appears in the window and in the terminal at once. It is denied with a reason, and Claude Code shows that reason.](docs/media/answer.gif)

Commands, edits, questions and new plans arrive at the right side of the window, numbered from the oldest, and the step that waits for an answer turns yellow with the same number. `Alt+A` allows once, `Alt+D` denies. The reason you write when you deny goes to the agent, which then looks for another way. **Always** saves a rule, such as every `npm test` or every edit in one folder, for this project or for all projects. **Settings**, **Rules** adds one by hand.

Claude Code asks in the terminal and in the window at the same time, and the first answer counts. LEMON does not change the permission settings of your agents. Where Claude Code suggests it with a request, **Allow, and do not ask for edits** changes the mode of that one conversation. When its window is not in front, a notification tells you that something waits.

### Go on without the terminal

![Message at the bottom of the canvas opens a field under the last answer of Claude Code. A message sent from there adds a step to the plan, the progress goes from 100% to 82% and back to 100%, and the answer of Claude Code comes back to the window.](docs/media/say.gif)

What used to take you back to a terminal is done in the window.

| In the terminal before                  | In the window                                                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typing the next instruction             | **Message** on the conversation opens a field. Lite has it beside the name of the conversation at the bottom, Pro in the tab **Conversation** of the right column |
| Stopping an agent                       | **Stop**, **Pause** and **Continue**                                                                                                                              |
| Going on with a conversation that ended | **Go on here**                                                                                                                                                    |
| Committing and pushing what was applied | **Commit** and **Push**, and **Pull and push** when the remote has newer commits                                                                                  |
| Merging a branch                        | **Apply to main**, after a preview of its commits and files                                                                                                       |
| Another way from an earlier moment      | **New branch from here** on the timeline                                                                                                                          |
| Changing a file yourself                | **Edit** and **Save** in the file view                                                                                                                            |
| Reading the output of a command         | **Output** beside the command                                                                                                                                     |
| The work on your other computer         | **Settings**, **Computers** pairs two computers with a code. The same repository is one project on both                                                           |

What a message does depends on the agent, and the field says it before you send ([Supported agents](#supported-agents)).

### Look at the code in Pro

![Pro shows the same work on a timeline, with a row for each feature and then for each agent. A click on a clip opens its step. A click on an earlier time lists the steps that going back would lose. Changes shows what undoing one set of changes would do, and Code flow lays out the files by folder.](docs/media/pro.gif)

**Lite** shows the plan and the requests. **Pro** shows the same work over time, with the code, and you switch between the two at the top of the window.

- **Timeline** has a row for each feature, agent or file, and a clip for each stretch of work on a step. The pattern of a clip says what was done: edits, reads, tests, commands. A wait for your answer is a clip of its own. Three rows below mark when files were saved, when tests ran and what was decided. Click a clip to see its step in the right column.
- Click an earlier time, and the window shows the project as it was then. **Go back to here** lists what you would lose and then undoes the changes of the files since that time. **New branch from here** writes that state to a new branch and leaves your folder as it is.
- **Changes** has the changed lines of each set of changes, with **Undo only this change**, and commits and pushes what is in your folder.
- **Code flow** arranges your folders and files by who uses whom and marks the file each agent is reading or editing. **Reach** shows everything that uses a file.
- **Saved answers** lists what is allowed without asking, what always asks, and the decisions the agents read.

**Settings**, **General** brings back the screens of the first beta: **Plan map** for Lite and **Workbench** for Pro.

### Give one task to both agents

![One task is given to Claude Code and Codex. Each works in a worktree of its own, and their two answers stand side by side. The one from Codex is chosen, two files are applied to main after 16 tests passed, and the result is committed and pushed from the same card.](docs/media/task.gif)

**New task** starts Claude Code, Codex or both from the window. Each works in a git worktree of its own. LEMON runs the project's check, such as `npm test`, in every copy and sends a failure back to its agent, up to two times. If both agents changed the same lines, **Compare** puts the two versions side by side, with what each gives for the same examples and how many tests each passes. You choose one, or write what you want instead and an agent combines them.

Your folder changes once, when you apply the result, and no commit is made. The button stays off while a check fails, or when your folder has changed since the copies were made. LEMON then offers to check the result again on the folder as it is now. Some of the files can be applied alone: the others wait as **Apply the rest** until you apply or discard them. After an approval, **Commit** and **Push** stand in the place of the request.

**Undo** takes back one file, one set of changes or an applied result. It shows you the lines first and refuses when a later change touches the same lines.

## Supported agents

|                                    | Claude Code                              | Codex                                               | Cursor                                    |
| ---------------------------------- | ---------------------------------------- | --------------------------------------------------- | ----------------------------------------- |
| Call                               | `/lemon app`                             | `$lemon app`                                        | `/lemon app`                              |
| Plan, map, changes, undo, timeline | Yes                                      | Yes                                                 | Yes                                       |
| Allow and deny in LEMON            | Yes, at the same time as in the terminal | Yes, at the same time or first in LEMON<sup>1</sup> | Deny only, Cursor asks itself             |
| Answer the agent's own questions   | Yes                                      | With Codex's shared daemon<sup>1</sup>              | No                                        |
| Start a task from LEMON            | Yes                                      | Yes                                                 | No                                        |
| Send a message from LEMON          | Yes<sup>2</sup>                          | Yes<sup>2</sup>                                     | No, Cursor takes messages in its own chat |
| Stop and pause from LEMON          | Yes, at the next tool call               | With Codex's shared daemon<sup>1</sup>              | Yes, at the next tool call                |

<sup>1</sup> Codex normally shares one background program between its terminals, and then it asks in both places. Started with `--no-daemon` or `-c`, it asks in LEMON first and after 60 seconds in the terminal, and its own questions stay in the terminal.

<sup>2</sup> Codex with its shared daemon gets a message at once. For Claude Code, and for Codex without the daemon, the message waits until the turn that runs has ended, and LEMON goes on with the conversation itself then. From there its requests come to the window alone, and the terminal it was in does not show what follows. The field says so before the first such message.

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

- Everything LEMON keeps is in one folder on your computer: `~/.local/share/lemonade` on Linux, `%LOCALAPPDATA%\lemonade` on Windows and `~/Library/Application Support/lemonade` on macOS.
- LEMON sends your records and your code nowhere. By itself it only asks the public repository, at its start and once a day, whether there is a newer version. The request carries the name LEMON and its version, and **Settings**, **General** turns it off. Paired computers talk to each other directly. The agents talk to their providers as they did before.
- LEMON reads no credential file and stores no API key.
- Opening a project runs no code and calls no model.

## Known limits

- LEMON is in beta. The Windows program is not signed, so Windows warns before it starts, and it does not run where Smart App Control is on.
- The packages for macOS are new. GitHub's Macs build them, install them and open them, on Apple's processors and on Intel's, with stand-ins for the agents. The app is not signed with a certificate of Apple, so macOS refuses its first start until you choose **Open Anyway**, and it does not install a newer version by itself.
- Cursor asks for permission itself. In LEMON you can deny one of its commands or pass it on.
- When an agent runs another command behind its tests, as in `npm test; echo done`, LEMON shows the result of the tests as unknown.
- When commands of two agents run at almost the same moment, a file that one of them wrote can be recorded for the other.
- A task in a copy needs a git repository with at least one commit. Where there is none, the window of a new task makes it with **Make a repository here**. Files that git ignores, such as `node_modules`, are not in the copy.

## Uninstall

- **In the window:** **Settings**, **About**, **Remove LEMON…**. It shows what goes, lets you choose whether your records go too, and asks once.
- **Linux, in a terminal:** `sh ~/.local/opt/lemonade/uninstall.sh`, with `--with-data` to remove your records too.
- **Windows:** Settings, Apps, Installed apps, LEMON, **Uninstall**.
- **macOS, in a terminal:** the lines under "Removing" in [docs/install.md](docs/install.md#removing), then move LEMON to the bin.

Each takes LEMON's entries out of the settings of your agents. [docs/install.md](docs/install.md) has the details, and what to do when something does not work.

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
