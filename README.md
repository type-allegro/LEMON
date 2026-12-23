<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/lemon-logo-dark.svg" />
    <img src="docs/media/lemon-logo-light.svg" alt="LEMON" height="72" />
  </picture>
</p>

<p align="center">
  A VS Code extension that shows what your coding agents are doing and why,<br />
  asks you before they run a risky command, and can undo what they changed.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#using-lemon">Using LEMON</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="extension/README.md">Guide</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <img alt="Version 0.2.0 beta" src="https://img.shields.io/badge/version-0.2.0--beta-F6D53F?labelColor=24221a" />
  <img alt="VS Code 1.95 or later" src="https://img.shields.io/badge/VS_Code-1.95%2B-F6D53F?labelColor=24221a" />
  <img alt="Linux and Windows, x64" src="https://img.shields.io/badge/platform-Linux_%7C_Windows-F6D53F?labelColor=24221a" />
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-F6D53F?labelColor=24221a" />
</p>

<p align="center">
  <img src="docs/media/overview.gif" alt="A task is typed for Claude Code in the LEMON window. The window shows its plan and current step, a map shows Claude Code and Cursor at work, an npm install is denied, and one changed file is reverted." />
</p>

<p align="center">
  <sub>Real Claude Code and Cursor sessions on a small example project. Waiting time is cut, and some parts are sped up.</sub>
</p>

LEMON works with Claude Code, Codex and Cursor. It starts tasks in Claude Code and Codex, and it follows the sessions you start yourself in a terminal or in Cursor. The agents keep using the logins they already have, so LEMON never asks for an API key.

## Why LEMON

A terminal prints everything an agent does, but the scroll does not tell you which step it is on, why it chose that step, or which part of the code it is in. With several agents running, you end up asking each of them how far along it is, and every question costs tokens.

LEMON records the sessions while they run and answers those questions on one screen.

## Install

You need VS Code 1.95 or later, `git`, and at least one of Claude Code, Codex and Cursor, installed and signed in.

1. Download the package for your system from [Releases](../../releases).

   | System                          | Package                                    |
   | ------------------------------- | ------------------------------------------ |
   | Linux x64 (glibc 2.34 or later) | `lemon-vscode-0.2.0-beta.0-linux-x64.vsix` |
   | Windows x64                     | `lemon-vscode-0.2.0-beta.0-win32-x64.vsix` |

2. Install it with **Extensions: Install from VSIX...** in the Command Palette, or from a terminal:

   ```sh
   code --install-extension lemon-vscode-0.2.0-beta.0-linux-x64.vsix
   ```

3. Open a project and press `Ctrl+Alt+L`.

LEMON also runs in Cursor: use `cursor --install-extension` with the same file. There is no macOS package yet.

## Using LEMON

### Connect an agent and start a task

![An agent is connected, a task is typed and started, and the window shows the plan, the current step and the source of each step](docs/media/start.gif)

Press **Connect** next to an agent you use. LEMON adds its hooks and its MCP server to that agent's settings, and **Disconnect** takes them out again ([which files](#what-connect-changes)). Then describe a task and press `Ctrl+Enter`. Sessions you start with `claude`, `codex` or `cursor-agent` in a terminal in the same folder appear in the list too.

The top of the window says what the agent is doing, why, and where in the code. In the timeline below, each step is marked with its source.

| Mark                | Source                                                                     |
| ------------------- | -------------------------------------------------------------------------- |
| **Fact**            | LEMON saw it happen, such as an edited file or the exit code of a command. |
| **LEMON inference** | LEMON concluded it from what it saw, by fixed rules and without a model.   |
| **Agent claim**     | The agent said so, and LEMON has not checked it.                           |

When an agent has to guess, it records the guess as an assumption, and LEMON shows it as not confirmed. Confirm it or change it, and it becomes your decision. Every session that starts later in that project is given your decisions, whichever agent runs it.

### Follow the agents on the map

![The Project Map with dashed borders where agents read and solid borders where they edit, then the impact of a change to one folder](docs/media/map.gif)

LEMON draws the **Project Map** from the imports in your code, starting at the entry points. It reads TypeScript, JavaScript, Python, Rust and Go.

- A dashed border marks a folder that an agent is reading. A solid border marks one that it is editing.
- The color and the letter say which agent it is: orange C for Claude Code, green X for Codex, purple U for Cursor.
- Click a folder to see what uses it, what changed in it and which tests cover it. **Highlight impact** marks everything that a change to the folder can reach.

### Approve, deny or always allow

![An approval card for npm install is denied with a reason, the agent goes on without the package, and npm test is always allowed](docs/media/approve.gif)

In a task you start from LEMON, the agent may read and edit the project's files. Shell commands and web access wait for your approval, except commands that only read. You can change this for each task under **Tools**.

The card shows the command and the risks LEMON sees in it: network access, dependency changes, secret files such as `.env`, writes outside the repository, deleting 20 or more files, and force pushes or hard resets. `Alt+A` approves and `Alt+D` denies. If you type a reason before you deny, the agent receives it.

**Always allow** saves a rule for commands that begin with the same words. A command that carries a risk still asks, unless you made the rule for that risk.

Sessions you start in a terminal keep asking there. LEMON can pause or stop them too, which takes effect at their next tool call.

### Look up a change and take it back

![The Why card explains a changed line, the Changes tab lists the files, and one file is reverted after a preview](docs/media/changes.gif)

Above each changed block, the editor names the agent that wrote it, the prompt it was for and whether the checks passed. **Why?** adds what the agent said and what it assumed. The **Changes** tab lists the files of a session or a Run with the same details.

You can revert one edit, one file, everything that followed from one prompt, a session or a Run. The preview changes nothing. When you confirm, LEMON checks the files again and refuses if a later edit overlaps. A revert is recorded like any other change, so it can be reverted as well.

### Split the work between agents

![Two agents work in their own worktrees, the merged result is tested, and seven files are applied after approval](docs/media/run.gif)

An **Isolated Run** gives one task to as many as six agents. Each works in its own git worktree, made from the same base. LEMON runs the verify command, such as `npm test`, in every worktree and sends a failure back to its agent, up to two times. Then it merges the worktrees and runs the command once more on the result.

LEMON writes to your own folder once, after you approve. If the folder changed while the agents were working, LEMON refuses and offers to rebuild the Run on the current state. If two agents changed the same lines, the Run stops at the conflict. You can pick a side, open the merge editor or hand it to an agent.

### More features

- Pair a laptop with your desktop, then watch, approve and message the desktop's sessions from the laptop.
- Import sessions that ran before you connected the agent.
- See the tokens and the cost of each session and Run, with a price table you can edit.
- Read the record, or add events from your own tools, with the `lemon` command and the [TypeScript SDK](sdk/README.md).
- Switch the interface between English and Korean with `lemon.language`.

## Supported agents

|                                   | Claude Code                                    | Codex                              | Cursor                   |
| --------------------------------- | ---------------------------------------------- | ---------------------------------- | ------------------------ |
| Follow sessions started elsewhere | Yes                                            | Yes                                | Yes                      |
| Map, Changes, **Why?** and revert | Yes                                            | Yes                                | Yes                      |
| Pause and stop                    | Yes                                            | Yes                                | Yes                      |
| Start a task from LEMON           | Yes                                            | Yes                                | No                       |
| Answer approvals in LEMON         | Tasks LEMON started                            | Tasks LEMON started or attached to | No, Cursor asks          |
| Send a message from LEMON         | Yes; in a terminal session, once its turn ends | Yes                                | Copied for Cursor's chat |
| Take part in a Run                | Yes                                            | Yes                                | No                       |

Codex runs LEMON's hooks only after you trust them. Type `/hooks` in a new Codex session once and trust the LEMON hooks.

## How it works

LEMON has two parts. The extension draws the windows. `lemon-host`, a Rust program that comes in the package, does the rest: it starts agents, receives events from their hooks, holds approvals, merges Runs and writes the record to a SQLite file on your disk. It keeps running when you close VS Code, so the agents go on working, and a request that needs you waits for up to 24 hours.

LEMON has no model of its own. What it shows comes from hooks, transcripts, git and your files. Agents can ask LEMON too. Through its MCP server they read your decisions, look up what depends on a file, and ask you a question and wait for the answer.

These numbers were measured with 0.2.0-beta.0 on a Linux laptop with an Intel i7-12700H.

| Measurement                                          | Result                                                               |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| From an event to its row on screen, in real sessions | median 0.23 s with Claude Code and 0.14 s with Codex, longest 0.46 s |
| One call of a LEMON hook                             | under 6 ms in 95% of calls                                           |
| First map of a project with 10,000 files             | 0.4 s                                                                |

### What Connect changes

| Agent       | Files                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| Claude Code | `.claude/settings.local.json` in the project, `~/.claude.json`, `~/.claude/skills/lemon/SKILL.md`       |
| Codex       | `hooks.json`, `config.toml` and `skills/lemon/SKILL.md` in `~/.codex`                                   |
| Cursor      | `hooks.json`, `mcp.json` and `cli-config.json` in `~/.cursor`, `.cursor/rules/lemon.mdc` in the project |

LEMON keeps a copy of each file before it writes. Disconnect puts that copy back. If the file has changed since, Disconnect removes only LEMON's entries.

## Your data

- Everything LEMON records stays in one folder on your computer: `~/.local/share/lemon-vscode` on Linux and `%LOCALAPPDATA%\lemon-vscode` on Windows.
- LEMON sends nothing to a service of its own. The agents talk to their providers as they did before.
- Opening a project runs no code and calls no model. LEMON stays off in Restricted Mode until you trust the folder.
- A paired laptop and desktop connect with keys you exchange yourself.

## Known limits

- LEMON is in beta, and it is not in the Visual Studio Marketplace yet.
- Files that an agent reads through a shell command such as `cat` are listed as a command. They do not light up on the map.
- The map shows up to 50,000 source files.
- A Run needs a git repository with at least one commit. Files that git ignores, such as `node_modules`, are not copied into its worktrees. If your tests need them, use a verify command that installs them first, such as `npm ci && npm test`.

## Uninstall

Before you uninstall the extension, run **LEMON: Disconnect Claude Code**, **LEMON: Disconnect Codex** or **LEMON: Disconnect Cursor** for each agent you connected. The host program and the recorded data stay until you remove them. The commands are in the [guide](extension/README.md#uninstalling).

## Development

You need Node.js 24.13 or later, npm 11, Rust 1.96 or later, and a C compiler for the bundled SQLite.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build:ext
node scripts/verify.mjs --fast        # format, types, lint and unit tests
node scripts/package-extension.mjs    # builds the VSIX for this system into out/
```

| Folder            | Contents                                                |
| ----------------- | ------------------------------------------------------- |
| `extension/`      | the VS Code extension                                   |
| `host/`           | `lemon-host`                                            |
| `sdk/`            | the TypeScript SDK                                      |
| `desktop/`, `ui/` | an earlier standalone app, which is no longer developed |

[docs/extension.md](docs/extension.md) is the specification, and [docs/architecture.md](docs/architecture.md) records the main decisions. To report a problem, open an [issue](../../issues) with the output of **LEMON: Show Log**. Check the log for anything private first.

## License

LEMON is made by TYPE-ALLEGRO and is available under the [MIT license](LICENSE.txt). Claude Code, Codex and Cursor are products of Anthropic, OpenAI and Anysphere. LEMON is not affiliated with them.
