# What agents really send

Recorded on 2026-12-25 with Claude Code 2.1.358, codex-cli 0.180.0 and cursor-agent 2026.12.15 in a real terminal (`docs/desktop.md` chapter 21), then cleaned: every ID, path and address is made up, and texts that agents add by themselves are gone.

- `payloads/<agent>.json`: the input of each hook the app uses, `{ event, about, payload }`. A test puts its own session ID, folder and transcript in.
- `transcripts/claude-*.jsonl`, `transcripts/codex-*.jsonl`: the lines of whole conversations with the order and the shape they had. Long texts are cut, and one line of each kind the engine does not read is kept.

| File                            | What happens in it                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-allowed-in-terminal`    | a command allowed in the terminal that runs for some seconds: `call-started` comes at its start                                             |
| `claude-parallel-and-esc`       | two commands of one message, each allowed by the hook; one allowed in the terminal; one stopped with Esc (`declined-call`, `user-rejected`) |
| `claude-plan-and-edit`          | a plan sent back with a reason (`toolDenialKind: "permission-rule"`), then started; edits with `originalFile`                               |
| `claude-question`               | `AskUserQuestion` with three questions answered by the hook                                                                                 |
| `claude-edit-search-mcp`        | an edit, a web search, a tool of an MCP server                                                                                              |
| `codex-hook-allow-and-deny`     | one command allowed and one denied by the hook. The denied one has no item, only the output of its call                                     |
| `codex-daemon-questions`        | one command allowed by the hook, one allowed and one declined through the daemon, a question of Codex's own                                 |
| `codex-question-in-terminal`    | two questions in one call without the daemon, answered in the terminal one after the other while the turn goes on                           |
| `codex-question-by-daemon`      | the same with the daemon: another client answers both in one message                                                                        |
| `codex-question-answered-twice` | answered in the terminal, then the first once more by another client                                                                        |
| `codex-question-after-turn`     | the turn ends first: each answer of another client begins a turn                                                                            |
| `codex-esc-and-tool`            | a tool of an MCP server, then two turns stopped with Esc                                                                                    |
