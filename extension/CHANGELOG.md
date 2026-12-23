# Changelog

## 0.2.0-beta.0

The first beta of LEMON for VS Code. It replaces the earlier alpha, which only recorded sessions, with a window to watch, steer and undo coding agents.

### Watch

- **Session window.** One window lists every session of the workspace and shows, for the selected one, what it is doing now, why, and where in the code. It opens by itself on the first run and again with `Ctrl+Alt+L`.
- **Interpretation steps.** The timeline says what the agent did and why, and names where each statement comes from: the agent's own words, something LEMON observed, or something LEMON inferred.
- **Follow files.** The file an agent reads or edits opens beside the window, with changed lines marked, without taking the focus from your typing.
- **Full session capture.** The plan, token counts, model changes, subagents and narration are read from each tool's own transcript, for Claude Code, Codex and Cursor.
- **Terminal commands.** Commands you type in the VS Code terminal are recorded with their exit code.
- **Import a past session** of any of the three tools that ran before you connected.
- **Attach to a running Codex session** from a terminal and steer it from LEMON.

### Steer

- **Start and drive** Claude Code and Codex sessions from the window, in your folder or in an isolated copy. Pause, continue, stop a turn, end or resume a session, and send a message in the middle of a turn.
- **Tool approvals.** Risky tool calls wait for you in the window, the sidebar or a notification. Deny with a reason, or choose Always allow to make a rule you can edit and remove.
- **Questions.** An agent can ask you a decision question through LEMON and wait for your answer.
- **Risk signals** for writes outside the repository, mass deletes, network use, secret files and force operations.
- **Connect and Disconnect** for Claude Code, Codex and Cursor, with their hooks, MCP server and skills, and a start screen that guides the first run.

### Understand

- **Project Map.** The modules and files of the workspace and how code flows between them, with live highlights where agents work, a mini map in the sidebar, and **Impact** for a file or symbol with its related tests.
- **Changes.** What an episode, a session or a Run changed, with provenance, verification and a confidence label for every change: Exact, Likely, By command or Unattributed.
- **Why did this change?** A CodeLens and hover on every changed block.
- **Decisions.** What you decided is kept apart from what agents only assumed.
- **Tokens and cost** per session and Run, with a price table you can override.

### Undo

- **Revert** one edit, one file, one episode, one session or one Run. LEMON previews first, refuses overlaps with ways forward and applies exactly once.
- **Runs.** Several agents work on subtasks in separate git worktrees. LEMON verifies each, merges and verifies the merge, and applies the result once after you approve it.

### Everywhere

- **Remote desktop.** Watch, approve and message sessions and Runs of a paired desktop from your laptop.
- **Korean and English** for every view, tab and notification.
- **The `lemon` command** and a TypeScript SDK that read the same host, and an OTLP receiver on loopback for agent telemetry.
- **Packages** for Linux x64 (with Windows and macOS built on their own systems), and the extension works in Cursor.
- **First-class interface** in dark, light and high contrast themes, with a walkthrough.
