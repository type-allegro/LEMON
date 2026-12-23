//! Wire types of the journal methods (docs/extension.md sections 3 and 22.2). Field names are
//! the ones of `extension/src/shared/journal.ts`.
//!
//! The records of section 22.2 are in `contract2`; `journal.since`, `journal.sessions`,
//! `journal.session`, `journal.episodes`, `journal.episode`, `journal.blame`,
//! `journal.decisions` and `journal.decide` return them. `Episode` and `Decision` at the top are
//! the contract 1 forms that only `journal.map` still returns (kept for the frozen contract 1
//! tests, section 6.11), where an "episode" is the session record; `BlameRange` and `Blame` are
//! the attribution of `Journal::blame` that the host reads itself.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Workspace {
    pub id: String,
    pub root: String,
    pub name: String,
    pub seq: i64,
}

/// The answer of `journal.open`: the workspace of the folder asked for, and the tree of the
/// checkout that folder is in, as `sessions.tree` names it: empty for the main checkout.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Opened {
    #[serde(flatten)]
    pub workspace: Workspace,
    pub tree: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub command: String,
    pub exit_code: Option<i64>,
    pub failed: bool,
    pub at: i64,
    pub event: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Verification {
    pub state: &'static str,
    pub checks: Vec<Check>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Counts {
    pub prompts: i64,
    pub edits: i64,
    pub commands: i64,
    pub failures: i64,
}

/// A session in its contract 1 form, as `journal.map` returns it: `session` is the agent's own
/// ID, `number` the number of its first episode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Episode {
    pub id: i64,
    pub number: i64,
    pub workspace: String,
    pub actor: String,
    pub session: String,
    pub title: String,
    pub model: Option<String>,
    pub tree: String,
    pub branch: Option<String>,
    pub state: &'static str,
    pub started: i64,
    pub updated: i64,
    pub ended: Option<i64>,
    pub counts: Counts,
    pub verification: Verification,
    pub seq: i64,
}

/// The event of section 22.2.
pub use contract2::JournalEvent;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Version {
    pub id: i64,
    pub workspace: String,
    pub tree: String,
    pub path: String,
    pub seq: i64,
    pub event: Option<i64>,
    pub hash: String,
    pub origin: String,
    /// Whether the path held no file then: its hash is the one of the empty text, which an empty
    /// file has too. `None` for a version stored before this was kept, or where nobody can say.
    #[serde(skip)]
    pub missing: Option<bool>,
}

impl Version {
    /// Whether the path was the same then as it is with this content: the same bytes, and a file
    /// both times or neither time. A version that does not know counts as the same.
    pub fn is(&self, hash: &str, missing: bool) -> bool {
        self.hash == hash && self.missing.is_none_or(|m| m == missing)
    }
}

/// A decision as stored, in the contract 1 form that `journal.map` returns: `episode` names the
/// session, like `session`. `record` gives the decision of section 22.2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub id: i64,
    pub number: i64,
    pub workspace: String,
    pub key: String,
    pub value: String,
    pub status: String,
    pub actor: String,
    pub episode: Option<i64>,
    #[serde(default)]
    pub session: Option<i64>,
    pub event: Option<i64>,
    pub rationale: Option<String>,
    pub paths: Vec<String>,
    pub supersedes: Option<i64>,
    pub replaced_by: Option<i64>,
    pub created: i64,
    pub confirmed: Option<i64>,
    pub seq: i64,
}

impl Decision {
    /// The decision of section 22.2, with `episode` the episode of section 3.1.
    pub fn record(&self, episode: Option<i64>) -> contract2::Decision {
        contract2::Decision {
            id: self.id,
            number: self.number,
            workspace: self.workspace.clone(),
            key: self.key.clone(),
            value: self.value.clone(),
            status: self.status.clone(),
            actor: self.actor.clone(),
            session: self.session,
            episode,
            event: self.event,
            rationale: self.rationale.clone(),
            paths: self.paths.clone(),
            supersedes: self.supersedes,
            replaced_by: self.replaced_by,
            created: self.created,
            confirmed: self.confirmed,
            seq: self.seq,
        }
    }
}

/// Who wrote lines `start`..`end` (1-based, inclusive), as `Journal::blame` finds them for the
/// host's own reads: `episode` names the session. `journal.blame` answers `contract2::Blame`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BlameRange {
    pub start: usize,
    pub end: usize,
    pub event: i64,
    pub episode: i64,
    pub actor: String,
    pub at: i64,
    pub exact: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Blame {
    pub ranges: Vec<BlameRange>,
    pub known: bool,
}

/// `journal.status` (section 22.1). `transcripts` counts the transcript cursors, `daemon` is
/// the Codex daemon link of section 11.6 and `otlp` the receiver of section 21.3, null while it
/// does not run. `hooks` says when each agent's own hooks were heard last (section 19.4).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub seq: i64,
    pub spool_pending: usize,
    pub spool_bad: usize,
    pub workspaces: usize,
    pub transcripts: usize,
    pub daemon: &'static str,
    pub otlp: Option<Value>,
    pub hooks: HooksHeard,
    pub schema: i64,
}

/// The time (Unix ms, of the machine the hook ran on) of the newest hook document of each agent,
/// null while none arrived.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct HooksHeard {
    #[serde(rename = "claude-code")]
    pub claude_code: Option<i64>,
    pub codex: Option<i64>,
    pub cursor: Option<i64>,
}

/// `journal.since` (section 22.1): the records of the workspace whose `seq` is above `after`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Since {
    pub events: Vec<JournalEvent>,
    pub sessions: Vec<contract2::Session>,
    pub episodes: Vec<contract2::Episode>,
    pub decisions: Vec<contract2::Decision>,
    pub steps: Vec<Value>,
    pub approvals: Vec<Value>,
    pub questions: Vec<Value>,
    pub runs: Vec<Value>,
    pub flow: Option<Value>,
    pub last: i64,
}

/// `journal.episode` (section 22.1): an episode with its session, its events, the decisions of
/// the episode and its steps.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EpisodeView {
    pub episode: contract2::Episode,
    pub session: contract2::Session,
    pub events: Vec<JournalEvent>,
    pub decisions: Vec<contract2::Decision>,
    pub steps: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VersionView {
    pub version: Version,
    pub text: Option<String>,
    pub previous: Option<String>,
    /// Nobody can say what the file was before this version: there is no `previous` then.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unrecorded: bool,
}

/// The records of docs/extension.md section 22.2 as the journal methods return them.
pub mod contract2 {
    use super::Verification;
    use serde::Serialize;
    use serde_json::Value;

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
    pub struct SessionCounts {
        pub episodes: i64,
        pub prompts: i64,
        pub edits: i64,
        pub commands: i64,
        pub failures: i64,
    }

    /// One agent conversation, or a person's or git's span (section 3.1).
    /// What LEMON could not read of a session (section 11.1); absent when it read everything.
    #[derive(Debug, Clone, Default, PartialEq, Serialize)]
    pub struct Unread {
        /// Transcript lines above the size limit.
        #[serde(skip_serializing_if = "Option::is_none")]
        pub long: Option<i64>,
        /// Transcript lines that hold something of the conversation this host does not know.
        #[serde(skip_serializing_if = "Option::is_none")]
        pub unknown: Option<i64>,
        /// Why the connection to an attached session was lost.
        #[serde(skip_serializing_if = "Option::is_none")]
        pub link: Option<crate::coded::Coded>,
    }

    #[derive(Debug, Clone, PartialEq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Session {
        pub id: i64,
        /// The number of its newest episode, which people read as `#14`; null before the first.
        pub number: Option<i64>,
        pub workspace: String,
        pub actor: String,
        pub tool: String,
        pub agent_session: Option<String>,
        pub title: String,
        pub model: Option<String>,
        pub tree: String,
        pub branch: Option<String>,
        pub state: &'static str,
        pub started: i64,
        pub updated: i64,
        pub ended: Option<i64>,
        pub counts: SessionCounts,
        pub verification: Verification,
        pub origin: String,
        pub control: Option<String>,
        pub process: Option<Value>,
        pub run: Option<String>,
        pub usage: Option<Value>,
        pub plan: Value,
        pub now: Option<Value>,
        pub risk: i64,
        /// The risks a client counts and names (section 16.3); `None` while the host still looks
        /// at events of the session.
        pub risks: Option<Vec<crate::risk::RiskCount>>,
        pub hooks_missing: bool,
        /// A hook of LEMON has run in the session (section 4.13).
        pub hooked: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub unread: Option<Unread>,
        pub episodes: Vec<i64>,
        pub host: String,
        pub seq: i64,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
    pub struct EpisodeCounts {
        pub edits: i64,
        pub commands: i64,
        pub failures: i64,
    }

    /// The work one instruction started inside a session (section 3.1).
    #[derive(Debug, Clone, PartialEq, Serialize)]
    pub struct Episode {
        pub id: i64,
        pub number: i64,
        pub workspace: String,
        pub session: i64,
        pub actor: String,
        pub title: String,
        pub instruction: Option<i64>,
        pub via: Option<String>,
        pub state: String,
        pub started: i64,
        pub ended: Option<i64>,
        pub counts: EpisodeCounts,
        pub verification: Verification,
        /// Its session is a sub-agent's: the agent that started it wrote the instruction.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        pub subagent: bool,
        pub seq: i64,
    }

    /// An event: `id` never changes, `seq` is the `seq` of its newest change, `episode` is null
    /// before the session's first instruction.
    #[derive(Debug, Clone, PartialEq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct JournalEvent {
        pub id: i64,
        pub seq: i64,
        pub workspace: String,
        pub session: i64,
        pub episode: Option<i64>,
        pub at: i64,
        pub actor: String,
        pub kind: String,
        pub summary: String,
        pub summary_code: Option<Value>,
        pub files: Vec<String>,
        pub detail: Value,
        pub call: Option<String>,
        pub confidence: Option<Value>,
        pub step: Option<i64>,
    }

    #[derive(Debug, Clone, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Decision {
        pub id: i64,
        pub number: i64,
        pub workspace: String,
        pub key: String,
        pub value: String,
        pub status: String,
        pub actor: String,
        pub session: Option<i64>,
        pub episode: Option<i64>,
        pub event: Option<i64>,
        pub rationale: Option<String>,
        pub paths: Vec<String>,
        pub supersedes: Option<i64>,
        pub replaced_by: Option<i64>,
        pub created: i64,
        pub confirmed: Option<i64>,
        pub seq: i64,
    }

    /// Who wrote lines `start`..`end` (1-based, inclusive) of the editor's text (sections 13.8
    /// and 18). Lines changed outside LEMON's view have no event, session, episode, actor or
    /// time and are `unattributed`.
    #[derive(Debug, Clone, PartialEq, Serialize)]
    pub struct BlameRange {
        pub start: usize,
        pub end: usize,
        pub event: Option<i64>,
        pub session: Option<i64>,
        pub episode: Option<i64>,
        pub actor: Option<String>,
        pub at: Option<i64>,
        pub exact: bool,
        pub confidence: Option<Value>,
        pub unattributed: bool,
    }

    /// `journal.blame`.
    #[derive(Debug, Clone, PartialEq, Serialize)]
    pub struct Blame {
        pub ranges: Vec<BlameRange>,
        pub known: bool,
    }

    /// The edit the session window shows (section 6.4), with its diff. Everything but the diff is
    /// what the event and its version say.
    #[derive(Debug, Clone, PartialEq, Serialize)]
    pub struct Editing {
        pub event: i64,
        pub episode: Option<i64>,
        pub at: i64,
        pub path: String,
        pub tree: String,
        pub added: i64,
        pub removed: i64,
        /// `None` for an imported edit, whose diff is the patch it was stored with.
        pub version: Option<i64>,
        /// A unified diff without file headers, of an imported edit as its transcript had it;
        /// `None` when no text of the file is stored.
        pub diff: Option<String>,
        /// The lines of the diff that are left out because it is too long.
        pub more: usize,
        /// The edit took the file away.
        pub deleted: bool,
        /// `true`, or the sentence that says why the edit cannot be reverted (section 13.6).
        pub revertable: Value,
    }

    /// `journal.session`.
    #[derive(Debug, Clone, PartialEq, Serialize)]
    pub struct SessionView {
        pub session: Session,
        pub episodes: Vec<Episode>,
        pub events: Vec<JournalEvent>,
        pub decisions: Vec<Decision>,
        pub steps: Vec<Value>,
        pub approvals: Vec<Value>,
        pub questions: Vec<Value>,
        /// Every risk signal of the session, however few of its events are here (section 16.3).
        pub signals: Vec<crate::risk::RiskSignal>,
        /// Absent in a page of earlier events, null while there is no such edit.
        #[serde(skip_serializing_if = "Option::is_none")]
        pub editing: Option<Option<Editing>>,
    }
}
