# Where the host did something else than the task says

Base `fc7b185`, protocol 1, Windows 10. D1 to D4 were found there. All four are closed (G2-HOST-3); each keeps the test that found it, now without `todo`. Nothing was weakened.

## D1. A refused write left a pending row in the ledger. Closed.

- Was: `project.edit` on a project whose head snapshot row was damaged answered `internal` and left a row with `pending = 1`.
- Cause: `store.rs` journaled the intent first and read the damaged parent snapshot only when it finished the write.
- Now: the ledger is checked before the intent is written (D2), and `Store::commit` and `Store::create` withdraw the intent of their own call when finishing it fails before the new project file is in place. When the new file is already in place the intent stays, and the next access finishes it exactly once. A failure of the database or of the project file in between is a `damaged` or `internal` answer and leaves the rows and the file as they were.
- Tests: `3. the snapshot in the head row of the database is replaced: the damaged bytes stay exactly as they were`; `host/tests/ledger.rs`, which makes each step fail (`Step::Verify`, `Intent`, `Journal`, `Install`, `Replaced`, `Visible`) and compares every row and the file.

## D2. Damage to a ledger row was not listed. Closed.

- Was: only the project file and the hash of the head row were checked, so damage to a snapshot or to the details of any other row, or a missing first row, showed up as `internal` in `history`, `change` and `edit`, or not at all.
- Now: a project is healthy only if every committed row parses and matches its hash (snapshot and details), each row points to the row before it, the first row has no parent, and the revisions count up without a hole (`store.rs` `verify_rows`). A project that is not healthy is listed with a `problem`, and `open`, `export`, `propose`, `impact`, `history`, `change`, `edit`, `confirm`, `revert`, `context.preview` and every `run.*` method on it answer `damaged` and write nothing (`rpc.rs` guards the run methods).
- Where it runs, and what it costs. A project with 1,000 revisions (frame-lab, each row about 3 KB of JSON), measured by `host/tests/ledger.rs`, `what_the_check_of_a_thousand_revisions_costs`, on a 12th Gen Intel Core i7-12700H under Linux:

  |                                                            | debug build (what the tests run) | release build |
  | ---------------------------------------------------------- | -------------------------------- | ------------- |
  | the check of every row                                     | 210 ms                           | 19 ms         |
  | the first `load` after a start (check included)            | 202 ms                           | 19 ms         |
  | a later `load`                                             | 0.4 ms                           | 0.1 ms        |
  | a `commit` on a ledger this host has checked               | 46 ms                            | 35 ms         |
  | a `commit` after another connection wrote (check included) | 250 ms                           | 47 ms         |

  The check reads every row, so its cost grows with the bytes of the whole history. It runs once per project and host start (at its first use: `project.list` for every project, or the first call on one). Before a write, inside the same transaction that journals the intent, it runs again only when it has to: when another connection has committed to the ledger since the last check (SQLite's `PRAGMA data_version` differs), or when the last row is not the one this host checked or wrote itself. A row that this host adds is read back and compared before it becomes visible.

  It ran before every write at first. Then the cost of one edit grew with the length of the history: building the 1,000-node scene of `scripts/measure.mjs` (3,600 edits, rows up to 278 KB, 430 MB of history) took 87 minutes on Linux and more than two hours on Windows, about 2.5 s for each of the last edits.

  Damage that another program writes through SQLite while the host runs is found by the next write, which stops before it journals anything, and from then on by every read until the host starts again. Damage to the bytes of the ledger file that does not go through SQLite, while the host runs, is found by the next read of that row (`history`, `change`, `revert`) or at the next start of the host; a write in between adds a sound row on top and changes no earlier row.

- Tests: the four `3. … the host starts, lists it with a problem and refuses it` cases for database damage; `damage_to_any_row_makes_the_project_unreadable_and_unwritable`, `every_call_on_a_project_with_a_damaged_row_answers_damaged` and `damage_by_another_connection_while_the_host_runs_is_found_by_the_next_write`, `the_ledger_is_read_once_per_start_and_again_only_after_another_connection_wrote` and `a_refused_write_and_a_withdrawn_write_do_not_confuse_the_next_one` in `host/tests/ledger.rs`.

## D3. `hello` and `shutdown` accepted params. Closed.

`rpc.rs` reads their params like every other method. A refused `shutdown` does not stop the host. Test: `5. hello and shutdown refuse unknown params like every other method`.

## D4. `context.preview` took any text as `proposal.field`. Closed.

`api.rs` `known_field` is the check of `project.impact` for the field (not empty, and the feature has it), and both methods call it, so the kind (`invalid`) and the sentence are the same. Tests: the `proposal.field` cases of test 2, and `2. context.preview refuses a proposal.field outside the ID alphabet like project.impact does`.

## E. A refused removal says why. Done.

`CardReader A cannot be removed: cases T01, E05 and T04 use its items.` Past three cases: `cases T01, E05, T04 and 3 more use its items.` The same for an item (`Item a1 cannot be removed: cases T01 and T04 use it.`). The other sentences of `project.edit` are in `tests/boundary/refusals.md`. Tests: `host/tests/refusals.rs` and `E. a removal that checks depend on is refused …`.

## Places where the contract and the task disagreed (not host defects)

- A new ID or field name in the ID alphabet is accepted at every place where the client picks one (`change`, `command`, `node.id`, `edge.id`, `case.id`, `item.id`, `setValue.field`, `case.field`, `proposal.field`), also `NUL`, `CON` and `COM1`, because an ID is never a path. Each such case is a test that asserts the call is accepted and that no file or folder under the root of the host is named like the ID (`tests/boundary/accept.mjs` makes the call valid in everything else).
- An unknown `focus` of `project.open`, `project.edit`, `project.confirm` and `project.revert` is served with the first resolver, as docs/protocol.md says. The test compares the evaluation with the one of an omitted focus: the two are the same, and the generated code names the resolver it runs, never the text it was given.
- There is no `project.import`. `hello.methods` has no such method, so nothing was tested for it (comment in `tests/boundary/table.mjs`).
- A frame of `MAX_FRAME + 1` bytes is refused by `lemonade-host client` (`wire::line`), which drops its bytes as they come, answers with code -32600 and kind `invalid`, and reads the next line. A Noise channel cannot be driven from a test, so the limit of the host side of the channel was not reached directly.
