# Engine contract v1

Domain types live in `host/src/domain.rs`. JSON uses camelCase. Domain modules return `anyhow::Result` for recoverable errors. Every stored Blueprint must pass validation. A project may be empty or partially wired during editing. No logic in the engine depends on fixture IDs or project names. The two sample constructors and the blank constructor in `samples.rs` supply tests.

## Graph and policy

Sources expose `items`. One resolver accepts up to four independent streams, addressed by `in0` through `in3`. Multiple resolvers can coexist. Resolve each case against its own feature, even when another feature is selected. A source may fan out to different resolvers. Each inlet accepts at most one edge. Don't connect the same source twice to one resolver. Gallery and Check consume the `groups` and `issues` outputs. Other features can chain `value` ports. Allow no cycles. Reject invalid connections without mutation. Use textual names only for display.

The active resolver uses connected sources only. `partition=key` compares key alone. `bucket+key` compares a tuple, independent of path delimiters. A collision is a group spanning more than one bucket. `preview` selects the preferred variant or RAW for a non-JPG camera original, falling back deterministically when absent. Without configuration use `key` and the first stable variant. Other fields are opaque. Original items are never mutated by grouping. A disconnected case referencing missing source inputs must fail visibly. Empty case inputs select all connected items. `groups`, `originals` and `collisions` compare counts for that subset. `preview` checks a variant or `$preference` against the chosen item. `value` compares the named field on a feature. A blank project reports zero checks.

`policy::evaluate(b: &Blueprint, focus: &str) -> Result<Evaluation>` returns all check results and the summary of the focused resolver, following adjacent edges or falling back to the first resolver for navigation. `code` is generated standalone ES module source. `testCode` is a companion ES module importing it from ./blueprint.mjs. Their results must match the host. `policy::impact(b: &Blueprint, p: &Proposal) -> Result<Impact>` previews without writes, enumerating downstream nodes and preserved active record IDs.

## Edits and history

`edit::validate(b: &Blueprint) -> Result<()>` checks structural and provenance invariants. `edit::apply(b: &Blueprint, e: &Edit, instruction: bool) -> Result<Blueprint>` returns a new valid revision. SetValue appends a successor with direct or instruction origin. Mark explicit assumptions as agent-origin hypotheses and guards as user limits. `edit::approve(b: &Blueprint, p: &Proposal) -> Result<Blueprint>` appends one confirmed decision, via record_key. Only the host can call this after review. Never turn guards into decisions. `edit::revert(b: &Blueprint, history: &History) -> Result<Blueprint>` applies a selective inverse preserving independent edits and refuses dependent changes. The audit history retains all previous states. Revisions increase on every accepted edit, including presentation changes.

## Persistence

`store::Store::open(root: &Path) -> Result<Store>` owns a private root, SQLite WAL ledger and per-project deterministic JSON. It never uses display names as paths. Methods below can take `&mut self`.

- `create(b: &Blueprint) -> Result<()>`, `list() -> Result<Vec<(String,String)>>` (ID, name), `load(project: &str) -> Result<Blueprint>`.
- `commit(change: &History) -> Result<()>` atomically checks the exact previous state, monotone revision, unique change ID, writes new source and records history. Replay of the identical change is idempotent. No implicit reparsing or execution of user code.
- `history(project: &str, limit: usize) -> Result<Vec<History>>` latest first, `get_change(project: &str, change: &str) -> Result<History>`.
- `db(&self) -> &rusqlite::Connection` and `db_mut(&mut self) -> &mut rusqlite::Connection` for separate run, receipt and observation tables. The caller supplies structural validation and enforces host exclusivity. Recover interrupted file replacement on open or load. Keep damaged originals and allow opening unrelated projects.

## Context

`context::build(b: &Blueprint, options: &Options, observations: &[Observation]) -> Result<Packet>`. Public `Options` contains `focus: String`, `role: Role`, `provider: Provider`, `proposal: Option<Proposal>`, `excluded: Vec<String>`, `budget: usize` (UTF-8 bytes), `progress: Vec<String>`. Preview and delivery use the identical body string and digest. Never include conversation transcripts. Include goal, constraints, active provenance and reasons, shared check contracts, counterexamples, dependencies, allowed writes, outstanding assumptions, failed observations and completion state. Optional notes can be filtered with reason. Refuse omissions of required items or an inadequate budget. Retain superseded values as history only.
