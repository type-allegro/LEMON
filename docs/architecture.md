# LEMON architecture decisions

Each decision keeps the names of its date. Since decision 008 the programs are `lemonade-host` and `lemonade`.

## 001 • Independent client and host

Electron, TypeScript, React Flow and Vite handle editing. Rust, Tokio and bundled SQLite handle persistence, proposals, processes and validation. A client leaving a session does not cancel it. Local IPC uses a private Unix socket or Windows named pipe. Remote execution must use a separate authenticated connection to a LEMON host. No public listener, service account or development coordinator is required.

## 002 • Blueprint v1

A project has a stable ID, name and goal. Each feature, typed connection, check and decision has an immutable ID. A decision addresses one feature and field. Its value, source, rationale and predecessor are separate from observations. A record can be user-authored, explicitly confirmed or an assumption. A guard states a limit. A passing check never changes provenance. An old record remains addressable after replacement.

Node position and folding belong to presentation. The semantic fingerprint excludes those fields. Context includes required guards, current values and the complete contract of any affected shared checker. Role-specific packets are frozen before dispatch and compared to what was delivered. The sample JSON provides inputs and independent expectations. Never preload an expected future decision as a current fact.

## 003 • Transaction and run boundaries

Protocol 1 requests carry an id and explicit operation. Changes require a matching base revision. An intent journal and versioned JSON snapshots recover interrupted writes without overwriting unknown content. Runs record their own unique identity, monotone event sequence, base fingerprint, writes, assignment, immutable packets, verification and final disposition. Implementation and regression execute in independent directories. Only the joined candidate can be verified. Acceptance compares the current semantics again, requires human intent and applies once. A reversal is a new version and cannot silently erase later work.

## 004 • Scope

Project content is data. Opening a Blueprint never launches a model or executes supplied code. Agents may propose bounded changes and observations only. The provider, destination, tool policy and exact transfer are disclosed before external work. Failed or uncertain requests are reconciled by identity before retry. No authentication data belongs in project JSON, logs or exported evidence.

## 006 • VS Code family extension (2026-12-17)

LEMON moves from a standalone editor to an extension for editors of the VS Code family, with the Rust host as its engine. The extension records what agents and people do, explains each changed line and keeps decisions apart from assumptions. LEMON works through the person's own Claude Code, Codex and Cursor and their logins; it has no model of its own. The standalone app was frozen then; decision 008 takes it up again, apart from the extension. Contract 1 of `docs/extension.md` (2026-12-17) specified this recording product; decision 007 extends it and contract 2 replaces that file's text.

## 007 • Contract 2: LEMON drives, shows and controls agents (2026-12-18)

Recording alone did not meet the product's purpose. A person who vibe-codes rarely reads code and must see within 5 seconds what an agent is doing and why, and must be able to stop it, approve or deny its tools, steer it and revert what it did. Contract 2 of `docs/extension.md` sets the direction:

- **Host-driven sessions.** The host starts and owns Claude Code (`claude -p` with stream-json input and output) and Codex (`codex app-server`) sessions with the person's existing CLI logins, sends messages into running turns, interrupts, stops and resumes them, and answers their tool approvals (Claude Code through an MCP permission prompt tool, Codex through app-server server requests). Because the host owns the processes, sessions survive a VS Code reload and can be watched and controlled from a paired laptop. Codex sessions running in Codex's shared daemon are attached the same way. A session reported by hooks, the driven stream, its transcript, MCP and telemetry is one episode, and each fact is stored once.
- **MCP.** `lemon-host mcp` gives agents tools to report steps and assumptions, ask the person a question, and read decisions, code flow, line history, changes and impact. Connect registers it, with skills, in all three tools and restores the configuration bytes on Disconnect.
- **Full transcripts.** Claude Code, Codex and Cursor transcripts are read incrementally for plans, narration, reasoning, tokens, model changes and subagents. Hooks stay the floor.
- **Code-flow map.** The Project Map shows static import, require, export, use and mod edges of TS/JS, Python, Rust and Go from the entry points, with live overlays of what the agents edit and read. The host uses hand-written scanners, checked against independent resolvers, and adds no parser dependency.
- **Session window.** One editor-area webview per VS Code window is the centre of the extension: sessions, the live timeline with interpretation steps labeled agent claim, LEMON inference or fact, the working file, plan, approvals, tokens and cost, risk, a composer, pause and stop. It replaces contract 1's sidebar trees, Activity panel, Episode panel and folder-area map.
- **Sessions and episodes.** A session is one agent conversation; an episode is the work one instruction (a prompt or a message, also one written mid-turn) started inside it. Contract 1 journals, which stored one episode per session, are migrated without changing blame.
- **Two languages.** The UI ships in English and Korean; agent-facing text stays English.
- **Act safely.** Reverts and Run applies follow the rule of decision 003: a preview changes nothing, applying re-checks the base and applies exactly once, and a conflict with subsequent work is refused. Runs reuse the alpha run state machines with git worktrees, merges and check commands in place of Blueprint packets and joins.

Decisions 001 to 004 keep holding: nothing runs or calls a model on open, an agent starts only from an explicit person action, the destination of remote work is confirmed, and no authentication data is stored.

## 008 • The desktop app, apart from the extension (2026-12-25)

LEMON becomes two products. The VS Code extension stays in the LEMON repository. The desktop app, development name lemonade, is built in this one, which began as a copy of LEMON at 1e1ff9cb. `docs/desktop.md` is its contract and `docs/design/app/` its approved screens.

- **Why.** A person works with an agent in a terminal and wants to see, at one look, what is finished, what is being done and what waits for them, and to answer there. That needs a window beside the terminal, not an editor. The window comes when the person calls it from the conversation (`/lemon app`). Starting agents from the window is possible in Pro, but it is not what the app is for.
- **Two modes, one app.** Lite has the plan map and the requests. Pro is the workbench. Both read one state.
- **Nothing shared but one file.** Data folder, programs, MCP server, hooks, branches, ports and window identity have names of their own, because the published extension recognises its entries by the words in them and removes what looks like its own. The only shared file is the skill `lemon`, because the word the person types is the same.
- **Only called conversations.** Hooks in the user's settings run in every conversation. In one that did not call LEMON they end after one look at a file: nothing is recorded, nothing is answered, no tool is offered where the agent can take tools back.
- **The transcript instead of a hook per tool.** The engine reads what an agent writes about itself. Hooks are left for what no file tells in time: the call, the request, the end.
- **The agent is never blocked.** Answers from the window are an offer beside the agent's own question. Without the window, the host or an answer the agent goes on as if LEMON were not there.
- **The plan is reported, not guessed.** Agents report the steps to the finished result; the percentage is computed from their sizes. Without a report LEMON shows less and makes up nothing.
- **One window, no service.** The host lives as long as a window or work started in the app needs it.

Decisions 001 to 005 and the engine part of 007 keep holding. What 006 and 007 say about VS Code windows is about the other repository.

## 005 • Renderer isolation and the operating system sandbox

The renderer always runs with context isolation, no Node integration, a strict Content-Security-Policy, blocked navigation and a preload bridge that exposes three members. These do not depend on the operating system.

The Chromium process sandbox stays on wherever the system allows it. Measured on Ubuntu 26.04 (2026-12-16): an unpacked Electron 45 aborts at start because unprivileged user namespaces are restricted by AppArmor and the bundled helper is not setuid root. Enabling it needs one administrator action, which an unpacked alpha cannot perform. So the Linux launcher probes for a usable user namespace. When the probe fails it starts LEMON with the process sandbox off, sets `LEMON_OS_SANDBOX=off`, and the app shows a permanent status bar warning with the command that turns the sandbox on. When the probe succeeds, or on Windows, the sandbox is on and nothing is shown. Tests record which mode they ran in.
