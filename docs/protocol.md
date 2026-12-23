# LEMON host protocol 1

The host owns projects, runs and evidence. Clients only ask. This file is the shared contract for `host/src/rpc.rs`, `host/src/api.rs`, `desktop/`, `ui/` and, for the methods of `docs/extension.md` (contract 2), `extension/` and `sdk/`. Types are in `host/src/domain.rs` and mirrored in `ui/contract.ts`. JSON uses camelCase.

## Transport

One JSON object per frame. A local client reaches the host through the private Unix socket or named pipe. A remote client uses the pinned link (`docs/architecture.md` 001). `lemon-host client --root <dir> [--link <profile>]` bridges either one to stdin and stdout: one request line in, one reply line out, strictly in order. A reply never contains a line break. Nothing is pushed. Clients poll; `journal.wait` (below) is a long poll that answers when something changed. A host serves at most 64 local connections at once (`docs/extension.md` section 2.3); a connection above that is closed unanswered.

## Envelope

Request: `{"jsonrpc":"2.0","protocol":1,"id":"<id>","method":"<name>","params":{...}}`. `id` is 1 to 80 characters of `A-Z a-z 0-9 _ -`.

Success: `{"jsonrpc":"2.0","id":"<id>","result":{...}}`.

Failure: `{"jsonrpc":"2.0","id":"<id>","error":{"code":-32000,"message":"<English sentence>","data":{"kind":"<kind>"}}}`. A request that cannot be parsed gets code -32600 and kind `invalid`. Its `id` is null. So do an empty line and a line above 16 MiB, whose bytes are dropped as they arrive: each line gets one reply, and the connection reads the next line. Only an input that ends before its line feed ends the connection with an error.

| kind          | Meaning                                                                                             | What the client may do                                                |
| ------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `invalid`     | Malformed or rejected input. Nothing changed.                                                       | Show the message.                                                     |
| `not_found`   | Unknown project, change, run or node.                                                               | Refresh lists.                                                        |
| `stale`       | `base` is not the stored revision, or a fingerprint no longer matches. Nothing changed.             | Reload, show what changed, let the user decide. Never retry silently. |
| `conflict`    | The change ID was used with different content, or a later change depends on the one being reverted. | Show the reason.                                                      |
| `unsupported` | Unknown method, wrong protocol, or not allowed on this connection.                                  | Hide or disable the feature and say so.                               |
| `damaged`     | A stored file failed validation. The original is kept untouched.                                    | Show the path-free message. Other projects stay usable.               |
| `internal`    | Anything else.                                                                                      | Show the message.                                                     |

## Rules

- Params are named. Unknown params and unknown methods are rejected.
- Reads never write. Opening a project never runs project content and never calls a model.
- Every write carries `base` (the revision the client last saw) and `change` (a client-generated ID, same alphabet as `id`). The host applies the write only if `base` equals the stored revision, and stores exactly one new revision.
- Repeating a write with the same `change` and identical content returns the stored result and applies nothing. This holds after a host restart.
- Every accepted write, including moves and folds, increases `revision` by one. `fingerprint` ignores position and folding, so it changes only when meaning changes.
- A remote connection may not call `shutdown`, nor a method that `docs/extension.md` section 15.3 keeps local (see Journal and extension methods).
- A reply above 16 MiB is replaced by an `invalid` error asking to narrow the selection.
- Error messages and logs never contain file system paths outside the project ID, keys or tokens.

## Methods

`ProjectState` is `{ blueprint, evaluation, fingerprint }`. `evaluation` is `policy::evaluate(blueprint, focus)`. `focus` is a node ID or omitted. When omitted or unknown the host uses the first resolver, and for a project without resolvers it returns the empty evaluation. The generated code names the resolver it runs, so the same resolver gives the same code whatever node was given.

| Method            | Params                                                            | Result                                                            |
| ----------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- |
| `hello`           | `{}`                                                              | `{ protocol, host, remote, os, version, time, started, methods }` |
| `shutdown`        | `{}` local only                                                   | `{ stopping: true }`                                              |
| `host.status`     | `{}`                                                              | `{ activeRuns: number, links: LinkStatus[] }`                     |
| `project.list`    | `{}`                                                              | `{ projects: ProjectSummary[] }` sorted by name, then ID          |
| `project.create`  | `{ template, name, goal }`                                        | `ProjectState`                                                    |
| `project.open`    | `{ project, focus? }`                                             | `ProjectState`                                                    |
| `project.edit`    | `{ project, base, change, edit, instruction, focus? }`            | `ProjectState & { change: Change }`                               |
| `project.propose` | `{ project, focus }`                                              | `{ proposal: Proposal }`                                          |
| `project.impact`  | `{ project, proposal }`                                           | `Impact`                                                          |
| `project.confirm` | `{ project, base, change, proposal, focus? }`                     | `ProjectState & { change: Change }`                               |
| `project.revert`  | `{ project, base, change, target, focus? }`                       | `ProjectState & { change: Change }`                               |
| `project.history` | `{ project, limit, before? }`                                     | `{ changes: Change[] }` newest first, `limit` 1 to 500            |
| `project.change`  | `{ project, id }`                                                 | `{ change: Change, before: Blueprint, after: Blueprint }`         |
| `project.export`  | `{ project }`                                                     | `{ json: string }` the deterministic stored JSON                  |
| `context.preview` | `{ project, focus, role, provider, proposal?, excluded, budget }` | `Packet`                                                          |

Details:

- `ProjectSummary` is `{ id, name, revision, problem }`. `problem` is `null` or a short sentence when the stored file is damaged. A damaged project is listed and cannot be opened (`damaged`).
- `project.create`: `template` is `"blank"`, `"frame-lab"` or `"inventory"`. The project always gets a new unique ID, so a template can be created more than once. Node, record and case IDs of a template are kept. `name` and `goal` replace the template's when they are not empty. They are required for `blank`.
- `project.edit`: `edit` is one `Edit`. `instruction` is `true` when the user asked in words and `false` for direct manipulation. Both produce the same kind of change at the same address. The result of `setValue` records the origin.
- `project.propose`: the host's suggested correction for the focused resolver (`domain::proposal_for`). It writes nothing.
- `project.impact`: a preview. It never writes, never changes `revision` and returns before and after evaluations, the affected node IDs and the preserved active record IDs. The field must have a record, with one exception: the `partition` of a resolver may be proposed while it has no record. Its current value is then the default `key`, so the proposal must name another value, and the preview compares against the default.
- `project.confirm`: the user confirms exactly one value. It appends one confirmed decision for `(proposal.node, proposal.field)` (`edit::approve`). Other assumptions keep their source. The value may be the one an assumption already has: then only its source changes. For any other record the proposal must change the field, as for `project.impact`. Confirming the `partition` of a resolver that has no record appends the first record of that field, which supersedes nothing.
- `project.revert`: applies the selective inverse of change `target` as a new revision (`edit::revert`). Unrelated later changes are kept. If a later change depends on it the host answers `conflict` and changes nothing.
- `project.history`: without `before` it returns the newest `limit` changes. With `before`, the ID of a change of this project, it returns only the changes older than that change (lower in the ledger of this project), newest first, at most `limit`, so a client reads the whole history in pages. An ID that is not a change of this project answers `invalid` with "Unknown change." and changes nothing.
- `Change` is `{ id, summary, via, at, revision, touched, before, after }`. `via` is `direct`, `instruction`, `confirm`, `revert` or `run`. `at` is Unix milliseconds. `revision` is the revision this change produced. `touched` lists the IDs of nodes, edges, records, cases and items that differ. `before` and `after` are fingerprints, so a move has equal values.
- `context.preview` returns the exact body that a dispatch would deliver for that role and provider (`context::build`). The preview and a later delivery of the same options have the same `sha256`.

The run methods `run.list`, `run.show`, `run.events`, `run.packet`, `run.artifact`, `run.start`, `run.pause`, `run.resume`, `run.cancel`, `run.retry`, `run.assign`, `run.approve`, `run.reject` and `run.recheck` are defined in `docs/runtime.md` under the same envelope and rules, and are on the bridge allow-list. Run commands carry `command` instead of `change`. Methods for remote hosts are added by `docs/remote.md`.

## Journal and extension methods

The VS Code extension (`docs/extension.md`, contract 2) uses the methods of its section 22.1 under the same envelope, error kinds and rules. Their params, results and types are defined there; this section states what every client of the host relies on.

| Module       | Methods                                                                                                                                                             | Remote                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `journal`    | `status`, `workspaces`, `open`, `since`, `wait`, `sessions`, `session`, `episodes`, `episode`, `blame`, `version`, `decisions`, `decide`, `record`, `ingest`, `map` | all except `open`, `record`, `ingest` and `map`                    |
| `session`    | `start`, `send`, `pause`, `interrupt`, `stop`, `resume`, `continue`, `list`, `show`                                                                                 | all                                                                |
| `approval`   | `request`, `wait`, `decide`, `list`, `rules`, `saveRule`, `removeRule`                                                                                              | all except `request` and `wait`, which only `lemon-host mcp` calls |
| `question`   | `answer`, `list`, `wait`                                                                                                                                            | all except `wait`                                                  |
| `mcp`        | `call`                                                                                                                                                              | none                                                               |
| `transcript` | `status`, `list`, `import`                                                                                                                                          | all                                                                |
| `flow`       | `graph`, `node`, `find`, `refresh`, `status`, `impact`                                                                                                              | all                                                                |
| `changes`    | `list`, `file`                                                                                                                                                      | all                                                                |
| `revert`     | `preview`, `apply`                                                                                                                                                  | all                                                                |
| `usage`      | `show`                                                                                                                                                              | all                                                                |
| `coderun`    | `start`, `list`, `show`, `events`, `preview`, `pause`, `resume`, `cancel`, `retry`, `assign`, `markDone`, `resolve`, `setVerify`, `approve`, `reject`, `recheck`    | all                                                                |

- **Who may call.** A local connection may call every method and `hello.methods` lists them all. A remote connection may call the protocol 1 methods without `shutdown` and the methods in the Remote column; `hello.methods` lists exactly those. Any other method on a remote connection answers `unsupported` with "<method> is not available on this connection." This replaces the earlier rule that a remote connection reaches no `journal.*` method.
- **Methods that have not landed.** Every method of the table is known to the host and listed in `hello.methods`. Until the slice of `docs/extension.md` section 28 that owns it lands, a method refuses unknown params like every other method (`invalid`) and otherwise answers `unsupported` with "This host does not support <method> yet." A client hides or disables the feature and says so, as for any `unsupported` answer.
- **Commands.** Writes carry `change` (journal, sessions, approvals, questions, reverts) or `command` (`coderun.*`) with the repeat rule above: the same ID with identical params returns the stored result and applies nothing, also after a host restart; the same ID with other params is `conflict`. They carry no `base`.
- **Workspace.** Every method except `journal.status`, `journal.workspaces`, `journal.open`, `journal.record`, `journal.ingest` and the internal ones takes `workspace` (an ID) or an ID that belongs to one, and an unknown one is `not_found`.
- **Sequence and event IDs.** Every stored journal change takes the next value of one global `seq`, and every record carries the `seq` of its newest change, so `journal.since { workspace, after, limit }` returns everything above `after` in `seq` order. An event also has an `id`: the `seq` it got when it was created, which never changes, while its `seq` moves when a later report fills one of its fields. Every reference to an event (a version's `event`, `detail.via`, blame ranges, steps, revert targets) is its `id`, and a client replaces a stored event when one with the same `id` arrives.
- **Long poll.** `journal.wait { after, timeoutMs }` answers `{ seq, changed }` at once when the highest stored `seq` is above `after`, else when a commit raises it or after `timeoutMs` (0 to 20000). `changed` lists the sorted IDs of the workspaces with a record above `after`, or `["*"]` for more than 64. At most 16 waits are held per host; the 17th answers at once. On a remote connection `timeoutMs` is at most 1000, because a remote channel serves one request at a time. A host whose `hello.methods` has no `journal.wait` is polled with `journal.since`.
- **Session and episode records.** The journal methods return the records of `docs/extension.md` section 22.2, where a session is one agent conversation and an episode the work of one instruction inside it. `journal.since` returns `{ events, sessions, episodes, decisions, steps, approvals, questions, runs, flow, last }`; an event names its `session` and its `episode`, which is null before the session's first instruction. `journal.episodes` returns episodes newest started first (`before` is a start time, `session` keeps the episodes of one session), and `journal.episode` returns `{ episode, session, events, decisions, steps }` of one episode. A `journal.blame` range is `{ start, end, event, session, episode, actor, at, exact, confidence, unattributed }`, with the episode of its event. `journal.decisions` and `journal.decide` return decisions with their `session` and `episode`. `journal.sessions` and `journal.session` return the session, episode and event records the same way. Only `journal.map` keeps the contract 1 result, where an episode is the record of one conversation, and no client calls it.

## Renderer bridge

The renderer has no Node access. The preload script exposes exactly this object as `window.lemon` (`Bridge` in `ui/contract.ts`):

- `call(method, params, options?)`: sends one request and resolves with a `BridgeReply`: `{ ok: true, result }`, or `{ ok: false, error: { message, kind, data? } }` for a refused request. It does not reject for a refusal, because an Error that crosses Electron's context bridge keeps only its message. `createHost` in `ui/app/host.ts` turns a refusal back into an `Error` with `kind` and `data`. `options` is `{ host?, confirm? }` (`CallOptions` in `ui/remote.ts`). An omitted `host` means the current host, which is this computer's host until the user selects another one with `hosts.select`. So every part of the app works against the current host without naming it.
- `info`: `{ platform, version, osSandbox }`. `osSandbox` is `false` only when the operating system refused the Chromium sandbox (decision 005 in `docs/architecture.md`). The UI then shows a permanent warning.
- `windowAction(action)`: `"minimize"`, `"maximize"` or `"close"` for the custom title bar.

A method is forwarded only when it is on the allow-list: every method of the Methods table and of `docs/runtime.md` except `shutdown`, and only when the chosen host lists it in `hello.methods`. The `hosts.*` methods (`ClientMethods` in `ui/remote.ts`) are answered by the main process itself and never forwarded. The main process validates the method name, that `params` is a plain object and `options`, assigns the request `id`, and never passes renderer text to a shell. Besides the host's kinds, the main process answers with `away`, `refused`, `incompatible` (the host cannot be reached, see `docs/remote.md`) and `unconfirmed` (the destination of a dispatch changed and the user has not confirmed it).

`hello` also reports `time` (host clock, Unix milliseconds, display only), `started` (when this host process started; a new value means it restarted) and `methods` (sorted names this connection may call; a remote connection never lists `shutdown` or a local-only method). `host.status.links` lists paired clients on a local connection and is empty on a remote one.
