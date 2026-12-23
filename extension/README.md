# LEMON: Watch, Approve and Undo Coding Agents

![The LEMON session window beside the code](media/screenshots/window.png)

A person who vibe-codes rarely reads code. LEMON lets that person see within 5 seconds what each coding agent is doing now and why, and lets them stop it, approve or deny its tools, steer it with a message, and revert what it did.

LEMON does this for Claude Code, Codex and Cursor inside VS Code. It starts and drives Claude Code and Codex sessions itself, records the sessions you start elsewhere, explains every changed line, keeps decisions apart from assumptions, shows the code flow of the project and where the agents are in it, and runs several agents in parallel worktrees whose result is applied once, after you approve it.

Every control (stop, deny, revert, apply) does exactly what it says once, or refuses and tells you why. A recording channel never slows down or breaks the agent it watches.

## Getting started

1. **Install** the extension. It carries its own `lemon-host` program for your system; there is nothing else to install.
2. **Open the window.** Run **LEMON: Open Session Window** from the Command Palette, press `Ctrl+Alt+L` (`Cmd+Alt+L` on a Mac) or choose the LEMON icon in the Activity Bar. On the first run it opens by itself.
3. **Connect your agents.** On the start screen, **Connect** the tools you use, or run **LEMON: Connect an Agent…**. Connect adds LEMON's hooks, its MCP server and its approval tool to the agent's own settings; **Disconnect** removes exactly those again.
4. **Start a task.** Type it into the composer at the bottom of the window, pick Claude Code or Codex, and press Send. Or run `claude`, `codex` or `cursor-agent` in a terminal in the same folder: the session shows up in the list as soon as it starts.

LEMON never asks for an API key. It uses the login the agent already has.

## The session window

One window shows every session of the workspace: running first, then recent ones, from this computer and from a paired desktop. For the selected session you see what it is doing now, why, and where in the code, then a timeline of its prompt, its steps, its tool calls and its changes. A context rail on the right keeps the plan, the risk signals, the tokens and cost and the changed files in view.

- **Interpretation steps** say what the agent did and why, and name the source of each statement: what the agent said, what LEMON observed, and what LEMON only inferred.
- **Follow files** opens the file the agent is reading or editing beside the window, with the changed lines marked. It never takes the focus away from you while you type.
- The window can be moved into its own window where your editor supports it.
- Everything is in English and in Korean (setting `lemon.language`; it follows the display language of VS Code by default).

## Steering and approvals

![Approval](media/screenshots/approval.png)

For sessions LEMON drives, risky tool calls wait for you. An approval card shows the command or the files, the risk it carries and the session that asked.

- **Approve** or **Deny** from the card, the Approvals view or a notification. A denial can carry a reason, which the agent receives.
- **Always allow** makes a LEMON rule (by tool, command prefix or path, for one session or all). Rules are listed in the window and the sidebar and you can edit or remove them. LEMON never writes the agents' own permission settings.
- **Pause**, **Continue**, **Stop this turn** and **End session** act on the running agent; a message you type mid-turn steers it.
- **Risk signals** are shown on the session and announced: writing outside the repository, deleting 20 or more files, network access, secret files such as `.env`, and force pushes or hard resets. A risky call in a session LEMON drives always asks you, unless you made the rule for that risk.

## Runs

A Run gives several agents separate subtasks, each in its own git worktree made from the same base. LEMON watches them, verifies each worktree with your check command, merges the results, verifies the merge and shows it as one change. **Approve Run** applies it exactly once; if the base moved meanwhile, LEMON refuses and offers a new Run instead. Conflicts are resolved in the merge editor or handed to an agent.

![A Run that was applied](media/screenshots/run.png)

## The code flow map

![Project Map](media/screenshots/map.png)

The **Project Map** shows the modules of the workspace and the way code flows between them, from the entry points down to files. Agents light up the nodes they are working in. It reads TypeScript and JavaScript, Python, Rust and Go. Large folders fold into clusters. Select a file or symbol to see its **Impact**: what depends on it and which tests are related.

## Changes and revert

![Changes](media/screenshots/changes.png)

The **Changes** tab lists what an episode, a session or a Run changed, with who changed each line and why: **Exact** when the edit was captured, **Likely** with a percentage, **By command**, or **Unattributed**. Above changed blocks in the editor a CodeLens answers **Why did this change?**.

**Revert** works on one edit, one file, one episode, one session or one Run. LEMON previews the reverse patch first and applies it only after you confirm. If a later edit overlaps, it refuses with ways forward and never changes half a file.

## Decisions

LEMON keeps what a person decided apart from what an agent only assumed. Agents record assumptions as they work; the Decisions view lists what needs you, what is current and what was retired. Confirm an assumption to make it a decision. An agent can also ask you a question through LEMON and wait for your answer in the window.

## Remote desktop

Pair your laptop with a desktop that runs LEMON (**LEMON: Pair with Desktop…**). The laptop then watches the desktop's sessions and Runs, approves their requests and sends them messages, and keeps working through a dropped connection without missing or doubling an event.

![A desktop session waiting for approval](media/screenshots/remote.png)

## More

- **Tokens and cost** per session and per Run, with billing read from the agent (subscription or API) and a price table you can override (`lemon.prices`).
- **Import a past session** of Claude Code, Codex or Cursor that ran before you connected.
- **Attach** to a Codex session that is already running in a terminal and steer it from LEMON.
- **The `lemon` command** (LEMON: Put the lemon Command on PATH) lists sessions and events, explains a line and records events from other tools, and a TypeScript SDK reads the same host.

## Privacy

Everything stays on your machines. LEMON keeps its journal in a folder on your computer and sends nothing to any service of its own. Opening a project never runs code or calls a model. The OTLP receiver that collects usage telemetry from agents listens on loopback (`127.0.0.1`) only and rejects every request without its token. Pairing a desktop connects two computers of yours with keys you exchange yourself.

## Requirements

- VS Code 1.95 or later, or another editor built on it, such as Cursor.
- At least one of Claude Code, Codex or Cursor, installed and signed in. LEMON starts Claude Code and Codex itself; Cursor sessions are recorded.
- `git`, for Runs and for the Changes of a workspace.
- Linux x64, Windows x64 or macOS. Each system has its own package, built on that system.

## Commands and settings

All commands start with **LEMON:** in the Command Palette. The settings are under **LEMON** in Settings: `lemon.language`, `lemon.follow.enabled`, `lemon.newTask.tools`, `lemon.risk.alwaysAsk`, `lemon.map.exclude`, `lemon.run.verifyCommand`, `lemon.prices`, `lemon.recordEdits`, `lemon.editor.codeLens`, `lemon.editor.decorations`.

## Uninstalling

Uninstalling the extension does not touch three things: the entries **Connect** made in your agents' settings, LEMON's host program, which goes on running so that agents can work while the editor is closed, and the folder with everything LEMON recorded. To remove those too, in this order:

1. **Disconnect.** While LEMON is still installed, open each project in which you connected an agent and run **LEMON: Disconnect Claude Code**, **LEMON: Disconnect Codex** or **LEMON: Disconnect Cursor**. The folder of step 4 holds what those settings said before, so do this first. If you already uninstalled LEMON, install it once more for this step.
2. **Uninstall** LEMON in the Extensions view.
3. **Stop the host** in a terminal. This also ends the sessions and Runs LEMON drives.
4. **Remove the folder.** This deletes LEMON's record of all sessions, changes and decisions. Your projects stay as they are.

Linux, steps 3 and 4:

```sh
~/.local/share/lemon-vscode/bin/lemon-host stop --root ~/.local/share/lemon-vscode
rm -r ~/.local/share/lemon-vscode
```

macOS:

```sh
"$HOME/Library/Application Support/lemon-vscode/bin/lemon-host" stop --root "$HOME/Library/Application Support/lemon-vscode"
rm -r "$HOME/Library/Application Support/lemon-vscode"
```

Windows, in PowerShell:

```powershell
& "$env:LOCALAPPDATA\lemon-vscode\bin\lemon-host.exe" stop --root "$env:LOCALAPPDATA\lemon-vscode"
Remove-Item -Recurse "$env:LOCALAPPDATA\lemon-vscode"
```

If you chose another folder with the setting `lemon.root` or the variable `LEMON_ROOT`, use that one. After Runs, `git worktree prune` in the project forgets the worktrees that were in the folder.

## License

LEMON is under the MIT license, which is in `LICENSE.txt` in the extension's folder. The programs of others that it contains are listed with their licenses in `THIRD-PARTY-NOTICES.txt` there.

## 한국어

LEMON은 코딩 에이전트(Claude Code, Codex, Cursor)가 지금 무엇을 하는지와 그 이유를 5초 안에 보여 주고, 멈추고, 도구 사용을 승인하거나 거부하고, 메시지로 방향을 바꾸고, 한 일을 되돌리게 해 줍니다. 표시 언어를 한국어로 바꾸면 모든 화면이 한국어로 나옵니다(`lemon.language`).

![세션 창](media/screenshots/window-ko.png)

![승인 카드](media/screenshots/approval-ko.png)

![프로젝트 맵](media/screenshots/map-ko.png)

![변경](media/screenshots/changes-ko.png)

![격리 실행](media/screenshots/run-ko.png)

![데스크톱 세션](media/screenshots/remote-ko.png)

### 제거하기

확장을 제거해도 세 가지는 그대로 남습니다. **연결**할 때 에이전트 설정에 넣은 항목, 편집기를 닫아도 에이전트가 일할 수 있게 계속 실행되는 LEMON 호스트 프로그램, LEMON이 기록한 내용이 모두 들어 있는 폴더입니다. 이것까지 없애려면 다음 순서로 하세요.

1. **연결 해제.** LEMON이 설치되어 있는 동안, 에이전트를 연결한 프로젝트를 하나씩 열고 **LEMON: Claude Code 연결 해제**, **LEMON: Codex 연결 해제**, **LEMON: Cursor 연결 해제** 가운데 연결한 것을 실행하세요. 연결하기 전의 설정 내용이 4단계의 폴더에 들어 있으므로 이 단계를 먼저 해야 합니다. 이미 LEMON을 제거했다면 이 단계를 위해 한 번 더 설치하세요.
2. 확장 보기에서 LEMON을 **제거**하세요.
3. 터미널에서 **호스트를 멈추세요.** LEMON이 실행하던 세션과 격리 실행도 함께 끝납니다.
4. **폴더를 지우세요.** 세션, 변경, 결정에 대한 LEMON의 기록이 모두 지워집니다. 프로젝트는 그대로입니다.

3단계와 4단계의 명령과 폴더 위치는 위의 [Uninstalling](#uninstalling)에 운영 체제별로 있습니다. `lemon.root` 설정이나 `LEMON_ROOT` 변수로 다른 폴더를 골랐다면 그 폴더를 쓰세요.
