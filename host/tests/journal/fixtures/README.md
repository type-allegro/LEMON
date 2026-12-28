Recorded from a real codex-cli 0.177.4 session on 2026-12-17 in a synthetic repository (docs/extension.md 5.5).
Paths are replaced by /work/shop and /home/user.

- codex-0.177.4-posttooluse.jsonl: two Bash PostToolUse payloads (npm test failing with exit 1, node --version passing). tool_response is the output text only.
- codex-0.177.4-transcript.jsonl: the two matching CommandExecution lines of the session transcript, with exit_code and duration.
- codex-0.177.4-clock-sleep.jsonl: the three rollout lines of one wait of 30 s with Codex's own tool (function_call, item_completed, function_call_output), recorded on 2026-12-22.
- claude-code-2.1.355-background-stream.jsonl and claude-code-2.1.355-background-transcript.jsonl: one `claude -p` run of 2026-12-22 whose agent let a sub-agent work in the background, ended its turn and got a turn of its own when the result came. The first file holds 16 lines of the stream-json, the second the 11 matching lines of the transcript. IDs of the account, hook commands, tool lists, thinking and the paths are left out or replaced.
- claude-code-2.1.355-background-hooks.jsonl and claude-code-2.1.355-background-interactive.jsonl: the interactive run of the same on 2026-12-22, as `{at, payload}` of every hook (11, `at` Unix ms) and 13 lines of its transcript, scrubbed the same way.

- cursor-agent-2026.12.15-hooks.jsonl: four payloads of a real headless session of the Cursor terminal agent (`cursor-agent -p`, version 2026.12.15-99da7c2) through a project .cursor/hooks.json: sessionStart, the failed npm test (postToolUseFailure), a Shell command that chains `lemonade-host note` after printf, and sessionEnd. user_email and paths are replaced. No beforeSubmitPrompt, afterAgentResponse or stop came.
- cursor-agent-2026.12.15-transcript.jsonl: the transcript of that session (transcript_path), paths replaced.
- cursor-agent-both-hooks.jsonl and cursor-agent-both-hooks-print.jsonl: every hook payload of two real cursor-agent 2026.12.15-99da7c2 sessions of 2026-12-22 in a folder where the hooks of Claude Code (`.claude/settings.local.json`) and of Cursor (`hooks.json`) are both installed, in the order the hooks ran. Each line is `{channel: "claude"|"native", installed, at, payload}`: `installed` is the event name the hook was registered under, `at` Unix ms. The first file is one interactive turn (43 lines); the second is `cursor-agent -p` (44 lines: 1 to 38 one turn, 39 to 44 a second one with `--resume`). IDs, paths, the account and the email are replaced; the repository is `/repo`.

## Driven sessions and MCP, recorded 2026-12-18

Recorded by the coordinator on this laptop with the user's existing CLI logins, in throwaway git repositories (shown as /work/repo). Paths, account data, the user's own hook commands and thinking signatures are scrubbed. Each line of the two session files is `{dir: "out"|"in"|"exit"|"timeout", t: ms since start, msg}`: `out` is what the client wrote to the agent's stdin and `in` is what the agent printed.

- codex-app-server-0.177.4.jsonl: `codex app-server` (codex-cli 0.177.4) driven over stdio JSON-RPC by codex-probe-client.mjs: two turns, four command approvals (two accepted, two declined), one turn/steer, one turn/interrupt, then thread/loaded/list and thread/read.
- claude-code-2.1.349-stream-json.jsonl: `claude -p --input-format stream-json --output-format stream-json --verbose --model claude-haiku-5-5 --mcp-config mcp.json --strict-mcp-config --permission-prompt-tool mcp__lemonade__request_approval` driven by claude-probe-client.mjs: one turn, a second user message written while the turn ran, one Bash call denied by the approval tool, one Write allowed, two report_step calls.
- lemon-mcp-probe-server.jsonl: Every message the stdio MCP server (mcp-probe-server.mjs) received from Claude Code and every tools/call reply it sent.

### Codex app-server, observed

- Transport: one JSON object per line on stdin and stdout. Replies carry `id` and `result` or `error`. The server sends its own requests with numeric ids starting at 0 (approvals) and expects `{id, result}` back.
- Handshake: `initialize {clientInfo: {name, title, version}}`, then the notification `initialized`.
- `thread/start {cwd, approvalPolicy: "untrusted", sandbox: "workspace-write"}` returns `thread` with `id`, `model` and `path`, the rollout JSONL under ~/.codex/sessions. That is the same file an outside Codex session writes, so the transcript reader and the driven session can share one parser.
- `turn/start {threadId, input: [{type: "text", text}]}`. Notifications follow: `turn/started` (turn id), `thread/status/changed`, `item/started` and `item/completed` for item types `userMessage`, `agentMessage` (`phase` = `commentary` or `final_answer`), `commandExecution` and `reasoning`; `item/agentMessage/delta` (streamed text), `item/commandExecution/outputDelta`, `thread/tokenUsage/updated` (`total` and `last` with input, cached input, output and reasoning output tokens, and `modelContextWindow`), `turn/completed` with `status`.
- Approvals: with `approvalPolicy: "untrusted"` every command, even `ls -la`, arrived as the server request `item/commandExecution/requestApproval {threadId, turnId, itemId, command, cwd, ...}`. The reply is `{decision}` with one of `accept`, `acceptForSession`, `acceptWithExecpolicyAmendment`, `decline`, `cancel`. A declined `touch blocked.txt` did not run (the file is absent; Codex logs "rejected by user"). `serverRequest/resolved` follows each reply. File changes ask through `item/fileChange/requestApproval` with the same decisions (not reached here: the agent wrote with the shell).
- Steering: `turn/steer {threadId, expectedTurnId, input}` during a running turn returned `{turnId}`; the text became a `userMessage` item of the same turn and the agent followed it (notes.txt got the extra line).
- Stopping: `turn/interrupt {threadId, turnId}` ended the running turn with `status: "interrupted"` about 2.5 s after the loop started.
- Reasoning items had empty `summary` with the default settings. Request summaries through the thread's config (`model_reasoning_summary`) and verify.
- The user's ~/.codex/hooks.json hooks also ran inside the app-server session (`hook/started`, `hook/completed`, source `user`). A Codex session LEMON drives will therefore also reach LEMON's own Codex hooks when Connect Codex is on: the two channels name the same thread id and must be merged into one episode, never two.
- With `sandbox: "workspace-write"` Codex created empty `.agents`, `.aws` and `.codex` folders in the working directory.
- The schema of every method is generated offline with `codex app-server generate-json-schema --experimental --out <dir>` (909 definitions) or `codex app-server generate-ts --out <dir>`.

### Claude Code stream-json, observed

- Input lines are `{type: "user", message: {role: "user", content: "<text>"}}`.
- Output: `system/init` (`session_id`, `tools`, `mcp_servers` with `status`, `model`, `permissionMode`, `apiKeySource: "none"` = the subscription login), `system/hook_started` and `system/hook_response` (the user's own hooks still run), `system/thinking_tokens`, `assistant` (content blocks `thinking` with empty text and a signature, `text`, `tool_use`; per-message `usage`), `user` (`tool_result`, with `tool_result_meta[].permission_decision`), `result/success` (`total_cost_usd`, `usage`, `duration_api_ms`).
- A user line written while a turn runs is taken into that turn (the reply said "per the mid-turn request"); both messages produced one `result`.
- `--permission-prompt-tool mcp__lemonade__request_approval` sends every permission check to the MCP tool with `{tool_name, input, tool_use_id}`, including calls to LEMON's own MCP tools. The tool answers with text that is JSON: `{"behavior":"allow","updatedInput":{...}}` or `{"behavior":"deny","message":"..."}`. The denied Bash call did not run (denied.txt is absent) and its tool_result is the deny message.
- The session's transcript is written to ~/.claude/projects/<cwd slug>/<session_id>.jsonl, the same place as an interactive session.
- Interrupting with `{type: "control_request", request_id, request: {subtype: "interrupt"}}` on stdin was not reached in this recording.
- Claude Code defers MCP tools behind ToolSearch; the agent looked them up before the first call.

### MCP handshake, observed

Claude Code 2.1.349 first sent `server/discover` (protocol 2026-07-28 in `_meta`). The probe server answered with an empty result and Claude Code then sent `initialize {protocolVersion: "2025-11-25", capabilities: {roots, elicitation}}`, `notifications/initialized`, `tools/list` and `tools/call {name, arguments, _meta}`. A server that does not implement `server/discover` should answer it with JSON-RPC error -32601 so the client falls back to `initialize`.

### Second probe and daemon attach, recorded 2026-12-18

- codex-app-server-0.177.4-patch.jsonl: one Codex turn that edits README.md with apply_patch. `item/fileChange/requestApproval {threadId, turnId, itemId, reason, grantRoot}` (the diff is on the fileChange item's `changes[].diff`), `turn/diff/updated {threadId, turnId, diff}` with the turn's unified git diff, commentary messages that narrate each step. No plan tool was offered, so no `turn/plan/updated`; reasoning summaries stayed empty with `config.model_reasoning_summary = "detailed"`.
- claude-code-2.1.349-interrupt.jsonl: Claude Code with `--include-partial-messages` and `--allowedTools mcp__lemonade__report_step`. `stream_event` lines carry text deltas. `{type: "control_request", request_id, request: {subtype: "interrupt"}}` stopped the running Bash call: `control_response` success, the tool_result became the rejection text plus "[Request interrupted by user for tool use]", `result` subtype `error_during_execution`. The next user line continued the same session (`system/init` again with the same session_id, then `result/success`). The -p tool list has no TodoWrite.
- codex-daemon-attach-0.177.4.jsonl: a second client attached to a terminal `codex` TUI session through the shared app-server daemon. The control socket (~/.codex/app-server-control/app-server-control.sock) speaks WebSocket with one JSON-RPC message per text frame. `thread/loaded/list` named the running threads; `thread/resume {threadId}` subscribed the client to live items, output deltas, token usage and the pending `item/commandExecution/requestApproval`, and the client's `accept` was applied. A thread id that is not loaded answers -32600 "no rollout found". Sessions started with `--no-daemon` cannot be attached this way.
- codex-daemon-attach-client.mjs: the client that recorded codex-daemon-attach-0.177.4.jsonl (WebSocket over the daemon control socket, one JSON-RPC message per text frame).

## Full Codex rollout, recorded 2026-12-18

`codex-0.177.4-rollout.jsonl` is the rollout file (`~/.codex/sessions/…/rollout-*.jsonl`) of one real Codex 0.177.4 app-server thread in a throwaway repository, driven by a probe client with `approvalPolicy: "untrusted"`, `sandbox: "workspace-write"` and `config.mcp_servers.lemon` set to a probe MCP server. Contract 2 section 11 (test C3) maps every line type it holds.

- Turn 1: a prompt asking for a plan, a new `notes.txt`, an edit of `math.js`, `node -e …` and `touch blocked.txt`; a `turn/steer` 1.5 s after the first item ("Also add a second line world to notes.txt."); the file change and three commands accepted, `touch blocked.txt` declined.
- Turn 2: the agent calls LEMON's `report_step` tool; the MCP elicitation was accepted with `persist: "session"`.
- Turn 3: a 10 s shell loop, interrupted with `turn/interrupt` 2.5 s after its first output (`turn_aborted`).
- Line types: `session_meta`, `turn_context`, `world_state`, `token_usage_record`; `event_msg` `task_started`, `thread_settings_applied`, `item_completed`, `token_count`, `task_complete`, `turn_aborted`; `response_item` `additional_tools`, `message` (developer, user, assistant with `phase`), `custom_tool_call`, `custom_tool_call_output`, `reasoning`. Codex 0.177.4 runs shell commands, patches and MCP calls in code mode, so they appear as `custom_tool_call` with their results in `event_msg` `item_completed` items.
- Scrubbed: paths as `/work/repo`, `/work/probe` and `/home/user`; account ids replaced; the base instructions, every developer message, the tool descriptions of `additional_tools`, long `world_state` and `thread_settings_applied` strings replaced by `[removed: N characters]`; `encrypted_content` removed. Every other field is as Codex wrote it.

## Claude Code sub-agent, recorded 2026-12-22

One interactive session of Claude Code 2.1.355 that starts one `Explore` sub-agent in the background, cut down to the lines the reader and the hooks use, for C27 to C30 (`host/tests/transcript/subagents.rs`).

- claude-code-2.1.355-agent-hooks.jsonl: the hook payloads, one `{at, event, payload}` per line. The calls of the sub-agent have `agent_id` and `agent_type`; the result of the `Agent` call comes at once, with `status` `async_launched` and `agentId`.
- claude-code-2.1.355-agent-session.jsonl: the session's own transcript, without a line of the sub-agent.
- claude-code-2.1.355-agent-sub.jsonl: the sub-agent's file, which Claude Code writes to `<session id>/subagents/agent-<agentId>.jsonl`: `isSidechain` true, `agentId`, the `sessionId` of the session.
- Scrubbed: paths as `/work/repo`; the lines and fields that hold the machine, the account, the tool list or the instructions are left out.

## Contract 1 journal

- contract1-journal.sqlite: a contract 1 journal (schema version 1) written on 2026-12-18 by the contract 1 code at base cba65a5 (its journal code is unchanged at 66080e3) from synthetic hook payloads, for J1 and the migration cases of docs/extension.md section 3.4 (host/tests/journal/migrate.rs). Workspace /work/shop: a Claude Code session with an edit before its first prompt, two prompts, a failed and a passing npm test, edits and a lemonade-host note; a Codex session with two prompts, apply_patch edits and git status; a person's save, decision and confirmation; a commit; a Claude Code session without a prompt. The temporary root was replaced by /work/shop with its workspace ID, and the file is in rollback-journal mode.
