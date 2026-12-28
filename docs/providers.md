# Providers

Source of truth: `host/src/provider.rs`. Recorded streams: `host/tests/replay/<provider>/<name>.jsonl`. This page follows decision 004: the provider, destination, tool policy and exact transfer are disclosed before external work.

## Verification status

The rules below are tested in two ways.

- **Stand-in (every check run).** A compiled mock executable named `codex` or `claude` in a private directory plays the files under `host/tests/replay`. Those files are hand-written in the shape the adapter expects. No provider, login or credential is involved.
- **Real CLI (on request, counted).** `node scripts/provider-smoke.mjs --provider <claude|codex> [--model <id>] --real-call` starts the real host, makes a synthetic project from a template in a temporary folder and runs one implementation task with the installed, signed-in CLI. It refuses a sixth call per provider on one operating system. On 2026-12-16 this passed with Claude Code 2.1.348 (Linux) and 2.1.334 (Windows) on `claude-haiku-5-5`, and with codex-cli 0.177.4 (Linux) and 0.174.0 (Windows): the reply was accepted, joined, verified and approved. What the real calls did and did not show is under "Checked against the real CLI".

## Common behaviour

- **One packet per ephemeral invocation.** The packet body is written to the child's stdin as UTF-8 bytes, then stdin is closed. It never appears in argv, the environment or a file. Length (1 byte to 16 MiB), provider and SHA-256 are re-checked before any process starts.
- **Order.** Settings check, packet checks, executable resolution, login check, run. A refusal at any step starts nothing later.
- **Executable.** Looked up by exact name (`codex`/`claude`, plus `.exe` on Windows) in absolute, non-world-writable `PATH` directories outside the run directory. Never `.`, a relative entry or PATHEXT.
- **Environment.** Cleared. Only `PATH` (the filtered one), OS profile locations (`HOME` on Unix; `SYSTEMROOT`, `WINDIR`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`, `TEMP`, `TMP` on Windows) and the two variables that move a CLI's login store (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) pass, and only when absolute and outside the run directory. API keys, endpoint overrides, proxies and loader variables never reach the CLI.
- **Containment.** The child runs in its own process group (Unix) or job object (Windows) and the whole tree is killed on cancel, timeout, completion or if the invoking future is dropped.
- **Login check.** Runs first with empty stdin, 15 s limit, 16 KiB per stream. Only a positive subscription signal passes. Its output is never forwarded or stored.
- **Reply.** `Reply { session, text, input_tokens, output_tokens, events }`. `events` holds allowlisted names in wire order, never CLI-supplied text. The answer is not the concatenation of the stream: Codex uses the last completed `agent_message` that is not commentary, Claude uses the `result` text.
- **Fail closed.** Any unknown event type, malformed line, event after completion, missing terminal event, nonzero exit or oversized output is an error. No partial answer is returned. Errors are fixed strings that never contain provider text, the packet or login output.

### Settings

```rust
pub struct Settings { pub model: Option<String>, pub limit: Duration }
invoke(provider, packet, cwd, &Settings, cancel)
```

`Settings::default()` is no model and a 180 s limit.

- **model.** Passed as the single argument `--model=<value>` only when it matches `[A-Za-z0-9._-]{1,64}`. Anything else (empty, longer than 64 bytes, spaces, `/`, `=`, `;`, `$`, control or non-ASCII characters) fails with `Invalid provider model` before the login check or any process. A model sits inside one argument, so it cannot become a separate flag. The adapter does not check that the model exists. No model means the CLI default, and argv is exactly the list below.
- **limit.** Clamped to 5..=600 seconds and applied to the run, not to the login check (fixed at 15 s).

## Codex

Argv, in order (`codex` in the run directory, stdin = packet):

```text
preflight: codex login status
run:       codex exec --json --ephemeral --ignore-user-config --ignore-rules
           --sandbox read-only --skip-git-repo-check --color never
           -c forced_login_method="chatgpt" -c model_provider="openai"
           -c approval_policy="never" -c web_search="disabled"
           -c project_doc_max_bytes=0 -c mcp_servers={}
           --disable multi_agent --disable multi_agent_v2 --disable shell_tool
           --disable unified_exec --disable shell_snapshot --disable apps
           --disable plugins --disable hooks --disable browser_use
           --disable browser_use_external --disable computer_use
           --disable image_generation --disable view_image --disable memories
           --disable skill_mcp_dependency_install --disable tool_suggest
           --disable request_permissions_tool --disable auth_elicitation
           --disable tool_call_mcp_elicitation
           [--model=<model>] -
```

The final `-` makes Codex read the prompt from stdin; the model argument goes just before it. Login passes only when `codex login status` prints exactly `Logged in using ChatGPT` on one of stdout or stderr and nothing on the other.

**Accepted events** (JSONL, one object per line): `thread.started` (valid `thread_id`, once), `turn.started` (once, after the thread), `item.started`, `item.updated`, `item.completed`, `turn.completed` (once, last, with optional numeric `usage.input_tokens` / `output_tokens`). Item types accepted: `reasoning` (ignored), `agent_message` (`phase` absent or `final_answer` becomes the answer; `commentary` is ignored; other phases are invalid).

**Failures**

| Stream                                                                                                                                                                                         | Error                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `command_execution`, `file_change`, `mcp_tool_call`, `collab_tool_call`, `web_search`, `tool_call`, `permission_request` item; `approval.requested`, `permission.requested`, `tool_call` event | `Provider tool or permission request denied` |
| `error` or `turn.failed` event, `error` item, or any object with an error, error status or `is_error`                                                                                          | `Provider reported an error`                 |
| Any other item or event type                                                                                                                                                                   | `Unsupported provider event`                 |
| Line that is not a JSON object, bad ids or counts, events out of order                                                                                                                         | `Invalid provider event`                     |
| Event after `turn.completed`                                                                                                                                                                   | `Unexpected event after provider completion` |
| Last line has no newline (stream cut)                                                                                                                                                          | `Truncated provider event`                   |
| Clean end without `turn.completed`                                                                                                                                                             | `Incomplete provider stream`                 |
| No non-empty final answer                                                                                                                                                                      | `Missing provider answer`                    |
| Line over 1 MiB                                                                                                                                                                                | `Provider event exceeded byte limit`         |

## Claude

Argv (`claude` in the run directory, stdin = packet):

```text
preflight: claude auth status --json
run:       claude -p --safe-mode --restricted --tools "" --strict-mcp-config
           --permission-mode dontAsk --permission-prompts none
           --disable-slash-commands --no-chrome --output-format stream-json
           --verbose --no-session-persistence [--model=<model>]
```

Login passes only when the status JSON has `loggedIn: true`, `authMethod: "claude.ai"`, `apiProvider: "firstParty"`, no API key source and `subscriptionType` one of `pro`, `max`, `team`, `enterprise`.

**Accepted events** (stream-json, one object per line): `system` with subtype `init` (first, valid `session_id`, no tools, no MCP servers, permission mode absent or `dontAsk`, no API key source), `system` with subtype `thinking_tokens` after `init` (a running count, no text), `rate_limit_event` (status `allowed` or `allowed_warning`), `assistant` (role `assistant`; `thinking`, `redacted_thinking` and `text` blocks only), `result` (last; `subtype: "success"`, `is_error: false`, string `result`, optional numeric `usage`). Every event after `init` must carry the same `session_id` when it has one.

**Failures**

| Stream                                                                                                                                                                                                                         | Error                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `tool_use`, `tool_result`, `user`, `control_request`, `permission_request` event; assistant block of any other type; init with tools or MCP servers; non-empty `permission_denials` or `tool_calls`; `stop_reason: "tool_use"` | `Provider tool or permission request denied` |
| `error` event, `result` that is not a success or has `is_error`, any object with an error, `errors` or error status                                                                                                            | `Provider reported an error`                 |
| `rate_limit_event` with another status                                                                                                                                                                                         | `Provider rate limit rejected`               |
| Init with an API key source                                                                                                                                                                                                    | `Unexpected provider authentication method`  |
| Other `stop_reason` besides `end_turn`                                                                                                                                                                                         | `Provider response stopped early`            |
| Any other event type or `system` subtype                                                                                                                                                                                       | `Unsupported provider event`                 |
| Not a JSON object, wrong role or content, session id changes                                                                                                                                                                   | `Invalid provider event`                     |
| Event after `result`                                                                                                                                                                                                           | `Unexpected event after provider completion` |
| Last line has no newline                                                                                                                                                                                                       | `Truncated provider event`                   |
| Clean end without `result`                                                                                                                                                                                                     | `Incomplete provider stream`                 |
| Line over 1 MiB                                                                                                                                                                                                                | `Provider event exceeded byte limit`         |

## Failures common to both

| Cause                                          | Error                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Cancelled before or during either stage        | `Provider cancelled`                                                                        |
| Run exceeds the limit (login check: 15 s)      | `Provider timed out`                                                                        |
| Login check or run exits nonzero               | `Provider login check exited unsuccessfully (…)` / `Provider CLI exited unsuccessfully (…)` |
| Login status not positive                      | `A verified <ChatGPT or Claude.ai subscription> login is required`                          |
| Login output over 16 KiB                       | `Provider login status exceeded limit`                                                      |
| Stderr over 64 KiB (read and discarded)        | `Provider stderr exceeded limit`                                                            |
| Stdout over 4 MiB, or more than 512 events     | `Provider stdout exceeded limit`, `Provider event count exceeded limit`                     |
| No `codex`/`claude` in a safe `PATH` directory | `No safe <name> executable on PATH`                                                         |
| Invalid model                                  | `Invalid provider model`                                                                    |

## Capabilities

`capabilities(provider)` returns static data and starts nothing.

| Capability          | Codex                             | Claude                              |
| ------------------- | --------------------------------- | ----------------------------------- |
| Structured events   | yes                               | yes                                 |
| Cancel              | yes                               | yes                                 |
| Pause               | no                                | no                                  |
| Resume              | no                                | no                                  |
| Model selection     | yes (`--model=<model>`)           | yes (`--model=<model>`)             |
| Tools               | none                              | none                                |
| Permission requests | denied                            | denied                              |
| Session persistence | none                              | none                                |
| Authentication      | subscription login only (ChatGPT) | subscription login only (Claude.ai) |

The same object lists the exact `args`, the `preflight` argv, accepted `eventKinds` and the limits below.

## Limits

| Limit            | Value                               |
| ---------------- | ----------------------------------- |
| Run time         | 180 s default, clamped to 5..=600 s |
| Login check time | 15 s                                |
| Packet           | 1 byte to 16 MiB                    |
| Login output     | 16 KiB per stream                   |
| Stdout           | 4 MiB, 512 events                   |
| One event line   | 1 MiB                               |
| Stderr           | 64 KiB                              |
| Model            | 1..=64 bytes of `[A-Za-z0-9._-]`    |

## Replay streams

Each provider has these files in `host/tests/replay/<provider>/`, and a test proves the mapping in the tables above for both on this OS:

`success`, `tool_request`, `permission_request`, `provider_error`, `truncated` (cut mid-line, no final newline), `oversized_line`, `incomplete` (valid events, no terminal event), and for Claude also `rate_limited`. A `{{FILL:N}}` token in a file stands for N filler bytes so the oversized stream is not stored at full size.

## Checked against the real CLI

Flags were checked on 2026-12-16 with `claude --help`, `claude auth status --help`, `codex exec --help`, `codex login status --help` and `codex features list`. Every flag the adapter passes is listed, and all 19 `--disable` names appear in `codex features list` of codex-cli 0.174.0 and 0.177.4. `multi_agent` is listed as **deprecated** and `request_permissions_tool` as **under development**, so a later release may remove or rename them; the adapter would then fail at the CLI.

The real calls (see "Verification status") showed:

- `claude auth status` accepts `--json` only. With `--safe-mode` it ends "unknown option", so the login check passes no session options.
- The Claude status JSON has the fields the login check reads, and `codex login status` prints `Logged in using ChatGPT` on stderr.
- A login store that was moved with `CLAUDE_CONFIG_DIR` is not found when only `HOME` is passed.
- `claude -p` with no prompt argument reads the whole prompt from stdin. The stream is `system`/`init` (no tools, no MCP servers, `permissionMode: "dontAsk"`, `apiKeySource: "none"`), then `system`/`thinking_tokens` counts, `assistant` messages with `thinking` and `text` blocks, `rate_limit_event` and `result`.
- The Codex `-c` keys and the Codex event stream are accepted as the adapter sends and reads them.

Still unverified:

- Real CLIs under cancel, a slow login store, a rate limit or a network failure. These paths are tested with the stand-in only.
- Other models and other CLI releases than the ones named above. A release that adds an event type is refused as `Unsupported provider event` until the adapter names it.
