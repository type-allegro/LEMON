//! The requests on screen (docs/desktop.md chapter 7): one list out of the approvals, the questions
//! and the changes that wait to be applied.
//!
//! The window reads this list after every change of the journal, so each row of a card comes from an
//! index or from the request itself, never from a pass over the events (section 16.2).
use super::{
    changes,
    compare::sides,
    events::{only_looks, task},
    model::{
        Answer, AppRequest, AppliedFile, ApplyDetail, Asked, AskedOption, ConflictDetail,
        ConflictSide, Detail, FileCount, PlanDetail, QuestionDetail, RequestBy, RequestEnd,
        RequestHow, RequestKind, RequestState, ToolDetail, Via, Where, call_id,
    },
    store,
};
use crate::{
    approval::{
        Approval, Rule,
        asks::{self, Ask},
        card,
        hooks::question_title,
        reads, record, rules, settings, title,
        waits::{self, Why},
    },
    coded::Coded,
    coderun::{self, Conflict, Run},
    plan,
    question::{self, aside},
    risk::RiskSignal,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    cell::OnceCell,
    collections::{HashMap, HashSet},
    path::Path,
    rc::Rc,
};

/// For how long an ended request stays in the list (section 7.8).
pub const SHOWN: i64 = 4_000;

/// Those that wait, of every project, the oldest first, then those that ended less than `SHOWN`
/// before `now`.
pub fn list(db: &Connection, now: i64) -> Result<Vec<AppRequest>> {
    let mut reader = Reader {
        db,
        rules: HashMap::new(),
        sessions: HashMap::new(),
        always_ask: OnceCell::new(),
    };
    let since = now - SHOWN;
    let mut all = Vec::new();
    for approval in reader.approvals("state='pending' AND ?1=?1", since)? {
        all.push(reader.of_approval(&approval)?);
    }
    // One that a rule answered as it came was never on screen. Nobody answered one that just ended.
    let ended = "decided>?1 AND state<>'pending'
      AND (decided_by IS NOT 'rule' OR decided<>requested)";
    for approval in reader.approvals(ended, since)? {
        all.push(reader.of_approval(&approval)?);
    }
    let questions: Vec<(String, String, Option<i64>)> = db
        .prepare_cached(
            "SELECT id, workspace, NULL FROM questions WHERE state='pending'
             UNION ALL SELECT id, workspace, answered FROM questions
               WHERE answered>?1 AND state<>'pending'",
        )?
        .query_map([since], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut seen = HashSet::new();
    for (id, workspace, answered) in questions {
        if let Some(aside) = aside::of(db, &id)? {
            if seen.insert(aside.request.clone()) {
                all.extend(reader.of_aside(aside.request, workspace)?);
            }
        } else if let Some((first, _)) = waits::of_codex(db, &id)? {
            if seen.insert(first.clone()) {
                all.extend(reader.of_codex(&first, workspace, answered)?);
            }
        } else if let Some(question) = question::load(db, &id)? {
            all.push(reader.of_question(&[question], workspace, answered)?);
        }
    }
    let runs: Vec<(String, i64)> = db
        .prepare_cached(
            "SELECT workspace, seq FROM coderuns
             WHERE state='verified'
               OR (state IN ('approved', 'rejected', 'superseded') AND updated_at>?1)",
        )?
        .query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (workspace, seq) in runs {
        for run in coderun::changed_since(db, &workspace, seq - 1, seq)? {
            // Work that is thrown away or checked again was asked about only when its result was there
            // to be applied.
            if run["state"] == "approved" || run["state"] == "verified" || had_result(&run) {
                all.push(reader.of_run(&run)?);
            }
        }
    }
    let merging: Vec<String> = db
        .prepare_cached(
            "SELECT id FROM coderuns WHERE updated_at>?1
               OR (state NOT IN ('approved', 'rejected', 'cancelled', 'superseded')
                 AND json_extract(merge, '$.state') IN ('conflict', 'resolving'))
             ORDER BY created_at, id",
        )?
        .query_map([since], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in merging {
        if let Some(run) = coderun::run_of(db, &id)? {
            reader.conflicts(&run, since, &mut all)?;
        }
    }
    all.sort_by_key(|request| match &request.ended {
        None => (0, request.at),
        Some(end) => (1, end.at),
    });
    Ok(all)
}

/// What the list needs of a session.
struct OfSession {
    /// Its conversation, when it called LEMON or was started in it.
    call: Option<String>,
    /// LEMON started it: nobody can answer it elsewhere.
    driven: bool,
    /// The Codex daemon has it, and the terminal shows it as well.
    attached: bool,
    /// It is an agent of a Run between two turns: the Run goes on when the person has answered.
    holds_run: bool,
}

struct Reader<'a> {
    db: &'a Connection,
    rules: HashMap<String, Rc<Vec<Rule>>>,
    sessions: HashMap<i64, Rc<OfSession>>,
    always_ask: OnceCell<bool>,
}

impl Reader<'_> {
    fn approvals(&self, which: &str, since: i64) -> Result<Vec<Approval>> {
        let mut stmt = self.db.prepare_cached(&format!(
            "SELECT {} FROM approvals WHERE {which} ORDER BY requested, seq",
            record::COLUMNS
        ))?;
        let rows = stmt.query_map([since], record::approval_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn session(&mut self, id: i64) -> Result<Rc<OfSession>> {
        if let Some(known) = self.sessions.get(&id) {
            return Ok(Rc::clone(known));
        }
        let row: Option<(Option<String>, bool)> = self
            .db
            .prepare_cached(
                "SELECT control, run IS NOT NULL AND NOT EXISTS(
                   SELECT 1 FROM episodes WHERE session=s.id AND state='running')
                 FROM sessions s WHERE id=?1",
            )?
            .query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let found = match row {
            Some((control, holds_run)) => OfSession {
                holds_run,
                call: store::conversation_of(self.db, id)?.map(|of| of.id()),
                driven: control.as_deref() == Some("driven"),
                attached: control.as_deref() == Some("attached"),
            },
            None => OfSession {
                call: None,
                driven: true,
                attached: false,
                holds_run: false,
            },
        };
        let found = Rc::new(found);
        self.sessions.insert(id, Rc::clone(&found));
        Ok(found)
    }

    fn rules(&mut self, workspace: &str) -> Result<Rc<Vec<Rule>>> {
        if let Some(known) = self.rules.get(workspace) {
            return Ok(Rc::clone(known));
        }
        let found = Rc::new(rules::of_workspace(self.db, workspace)?);
        self.rules.insert(workspace.to_owned(), Rc::clone(&found));
        Ok(found)
    }

    fn always_ask(&self) -> bool {
        *self.always_ask.get_or_init(|| {
            self.db
                .path()
                .and_then(|path| Path::new(path).parent())
                .is_none_or(settings::always_ask)
        })
    }

    fn step(&self, workspace: &str, call: Option<&String>) -> Result<Option<String>> {
        call.map_or(Ok(None), |call| {
            plan::store::step_of(self.db, workspace, call)
        })
    }

    fn of_approval(&mut self, approval: &Approval) -> Result<AppRequest> {
        let ask = asks::of(self.db, &approval.id)?;
        let session = self.session(approval.session)?;
        let open = approval.state == "pending";
        let kind = ask.as_ref().map_or(RequestKind::Tool, |ask| ask.kind);
        let place = match &ask {
            Some(ask) => ask.place,
            None if session.driven => Where::Window,
            // The terminal of an attached Codex shows the same question (docs/extension.md 11.6).
            None => Where::Both,
        };
        let signals = record::signals_of(approval);
        let answerable = open && place != Where::Terminal;
        let cursor = approval.tool == "cursor";
        let offers = if answerable && kind == RequestKind::Tool && !cursor {
            card::offers(approval, &signals)
        } else {
            Vec::new()
        };
        let modes = if answerable {
            asks::modes(self.db, &approval.id)?
        } else {
            Vec::new()
        };
        let can = if answerable {
            can(kind, ask.as_ref(), cursor, !offers.is_empty())
        } else {
            Vec::new()
        };
        let detail = match (&ask, kind) {
            (Some(ask), RequestKind::Question) => Detail::Question(QuestionDetail {
                questions: asked(&ask.body),
                why: None,
            }),
            (Some(ask), RequestKind::Plan) => Detail::Plan(self.plan_detail(approval, ask)?),
            _ => Detail::Tool(Box::new(self.tool_detail(
                approval,
                ask.as_ref(),
                signals,
                open,
            )?)),
        };
        let call = match &ask {
            Some(ask) => Some(call_id(&ask.agent, &ask.conversation)),
            None => session.call.clone(),
        };
        let ended = match ask.as_ref().and_then(|ask| ask.ended.clone()) {
            _ if open => None,
            Some(end) => Some(end),
            None => Some(self.end_of(approval)),
        };
        Ok(AppRequest {
            id: approval.id.clone(),
            kind,
            via: Via::Approval,
            project: approval.workspace.clone(),
            step: self.step(&approval.workspace, call.as_ref())?,
            call,
            session: Some(approval.session),
            agent: approval.tool.clone(),
            agents: None,
            subagent: ask.and_then(|ask| ask.subagent),
            title: match kind {
                RequestKind::Tool => title::asked(approval),
                _ => approval.title.clone(),
            },
            at: approval.requested,
            place,
            goes_on: false,
            can,
            offers,
            modes,
            detail,
            state: state_of(ended.as_ref()),
            ended,
        })
    }

    /// How a request ended that no hook asked: the engine's own words of it.
    fn end_of(&self, approval: &Approval) -> RequestEnd {
        let by = match approval.decided_by.as_deref() {
            Some("rule") => RequestBy::Rule,
            _ => RequestBy::Window,
        };
        let (how, by, text) = match approval.state.as_str() {
            "approved" => (RequestHow::Allowed, by, None),
            "denied" => (RequestHow::Denied, by, None),
            _ => asks::said_of(why_of(self.db, &approval.id)),
        };
        RequestEnd {
            at: approval.decided.unwrap_or(approval.requested),
            how,
            by,
            text: text.unwrap_or_else(|| asks::said(RequestKind::Tool, &approval.tool, how, by)),
        }
    }

    fn tool_detail(
        &mut self,
        approval: &Approval,
        ask: Option<&Ask>,
        signals: Vec<RiskSignal>,
        open: bool,
    ) -> Result<ToolDetail> {
        let detail = &approval.detail;
        let text = |key: &str| detail[key].as_str().map(str::to_owned);
        let rows = card::rows(approval, &signals);
        let reason = match detail["reason"]["text"].as_str() {
            Some(said) => Some(said.to_owned()),
            None => self.said_before(approval, ask)?,
        };
        let rule = if open {
            self.but_for_a_risk(approval, ask, &signals)?
        } else {
            None
        };
        Ok(ToolDetail {
            what: approval.kind.clone(),
            name: approval.tool_name.clone(),
            command: text("command"),
            cwd: text("cwd"),
            files: detail["files"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|file| {
                    Some(FileCount {
                        path: file["path"].as_str()?.to_owned(),
                        added: count(&file["added"]),
                        removed: count(&file["removed"]),
                    })
                })
                .collect(),
            diff: text("diff"),
            input: detail["input"].clone(),
            reason,
            connects: rows.connects,
            changes: rows.changes,
            undo: rows.undo,
            risk: signals,
            rule,
        })
    }

    /// The last sentence the agent wrote before the call, in the turn that asks. Only the words of
    /// who asks count: a subagent has its own. Once it did or asked for something else, they were said
    /// of that.
    fn said_before(&self, approval: &Approval, ask: Option<&Ask>) -> Result<Option<String>> {
        let child = ask.and_then(|ask| ask.child.as_ref());
        let said: Option<(i64, i64, String)> = self
            .db
            .prepare_cached(
                "SELECT id, at, detail FROM events INDEXED BY events_message
                 WHERE session=?1 AND kind='message' AND at>=0 AND at<=?2
                   AND at>=COALESCE((SELECT MAX(at) FROM events INDEXED BY events_prompts
                     WHERE session=?1 AND kind='prompt' AND at<=?2), 0)
                   AND json_extract(detail, '$.subagent') IS ?3
                 ORDER BY at DESC, id DESC LIMIT 1",
            )?
            .query_row(params![approval.session, approval.requested, child], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        let Some((id, at, detail)) = said else {
            return Ok(None);
        };
        if self.asked_since(approval, child, at)? || self.did_since(approval, child, (id, at))? {
            return Ok(None);
        }
        let detail: Option<Value> = serde_json::from_str(&detail).ok();
        Ok(detail.and_then(|detail| card::last_sentence(detail["text"].as_str()?)))
    }

    /// Whether who asks has asked for something else since `from`.
    fn asked_since(&self, approval: &Approval, child: Option<&String>, from: i64) -> Result<bool> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM approvals a LEFT JOIN asks k ON k.id=a.id
                   WHERE a.session=?1 AND a.requested BETWEEN ?2 AND ?3 AND a.id<>?4
                     AND k.child IS ?5)
                 OR ?5 IS NULL AND EXISTS(SELECT 1 FROM questions
                   WHERE session=?1 AND asked BETWEEN ?2 AND ?3)",
            )?
            .query_row(
                params![
                    approval.session,
                    from,
                    approval.requested,
                    approval.id,
                    child
                ],
                |r| r.get(0),
            )?)
    }

    /// Whether who asks has done something since its words but look. What it asks for may be recorded
    /// before the request is, and a command that failed in the sandbox is asked for once more.
    fn did_since(
        &self,
        approval: &Approval,
        child: Option<&String>,
        (id, at): (i64, i64),
    ) -> Result<bool> {
        let own = approval.detail["command"].as_str();
        let mut query = self.db.prepare_cached(
            "SELECT kind, json_extract(detail, IIF(kind='tool', '$.name', '$.command'))
             FROM events INDEXED BY events_time
             WHERE session=?1 AND at BETWEEN ?2 AND ?3 AND (at, id)>(?2, ?4)
               AND (kind IN ('command', 'edit', 'tool')
                 OR kind='subagent' AND json_extract(detail, '$.phase')='start')
               AND actor<>'person' AND json_extract(detail, '$.subagent') IS ?5",
        )?;
        let mut rows = query.query(params![approval.session, at, approval.requested, id, child])?;
        while let Some(row) = rows.next()? {
            let (kind, what): (String, Option<String>) = (row.get(0)?, row.get(1)?);
            let what = what.as_deref().unwrap_or_default();
            let is_no_deed = match kind.as_str() {
                "command" => Some(what) == own || reads::only(what),
                "tool" => what == approval.tool_name || only_looks(what),
                "subagent" => matches!(approval.tool_name.as_str(), "Agent" | "Task"),
                _ => false,
            };
            if !is_no_deed {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The rule that covers the request and was not made for its risk.
    fn but_for_a_risk(
        &mut self,
        approval: &Approval,
        ask: Option<&Ask>,
        signals: &[RiskSignal],
    ) -> Result<Option<Coded>> {
        if signals.is_empty() || ask.is_some_and(|ask| ask.kind != RequestKind::Tool) {
            return Ok(None);
        }
        let always_ask = self.always_ask();
        // What a terminal conversation asks is covered by the rules of the person alone (section 7.9).
        let is_terminal = ask.is_some() || self.session(approval.session)?.attached;
        let rules = self.rules(&approval.workspace)?;
        Ok(rules
            .iter()
            .find(|rule| {
                (!is_terminal || rules::is_persons(rule))
                    && card::matches(rule, approval)
                    && !crate::risk::rule_allows(signals, &rule.risk, always_ask)
            })
            .map(card::but_for_a_risk))
    }

    /// The agents of the project's conversations that have not ended, the first to call first.
    fn agents_at_work(&self, workspace: &str) -> Result<Vec<String>> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT agent FROM called WHERE workspace=?1 AND ended IS NULL ORDER BY called",
            )?
            .query_map([workspace], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    fn plan_detail(&self, approval: &Approval, ask: &Ask) -> Result<PlanDetail> {
        let workspace = approval.workspace.as_str();
        let plan = match &ask.plan {
            Some(id) => plan::store::current(self.db, workspace)?.filter(|plan| plan.id == *id),
            None => None,
        };
        let steps = plan.as_ref().map_or(&[][..], |plan| &plan.steps);
        let mut agents = vec![ask.agent.clone()];
        let named = steps.iter().flat_map(|step| &step.owners);
        let others = named.filter_map(|owner| owner.split('/').next().map(str::to_owned));
        for agent in others.chain(self.agents_at_work(workspace)?) {
            if !agents.contains(&agent) {
                agents.push(agent);
            }
        }
        let keeps = self
            .db
            .prepare_cached(
                "SELECT value FROM decisions
                 WHERE workspace=?1 AND status IN ('decided', 'confirmed') ORDER BY id",
            )?
            .query_map([workspace], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let text = ask.body.as_str().filter(|text| !text.trim().is_empty());
        let last_message = if ask.plan.is_none() && text.is_none() {
            self.last_message(approval, ask.child.as_ref())?
        } else {
            None
        };
        Ok(PlanDetail {
            plan: ask.plan.clone(),
            text: text.map(str::to_owned),
            last_message,
            steps: u32::try_from(steps.len()).unwrap_or(u32::MAX),
            size: steps.iter().map(|step| step.size).sum(),
            agents,
            keeps,
        })
    }

    /// The last words of the agent that asks for a plan, or of its subagent `child`, since the person's
    /// last prompt (section 7.5).
    fn last_message(&self, approval: &Approval, child: Option<&String>) -> Result<Option<String>> {
        let said: Option<Option<String>> = self
            .db
            .prepare_cached(
                "SELECT json_extract(detail, '$.text') FROM events INDEXED BY events_message
                 WHERE session=?1 AND kind='message' AND at>=0 AND at<=?2 AND actor<>'person'
                   AND at>=COALESCE((SELECT MAX(at) FROM events INDEXED BY events_prompts
                     WHERE session=?1 AND kind='prompt' AND at<=?2), 0)
                   AND json_extract(detail, '$.subagent') IS ?3
                 ORDER BY at DESC, id DESC LIMIT 1",
            )?
            .query_row(params![approval.session, approval.requested, child], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(said.flatten().filter(|text| !text.trim().is_empty()))
    }

    /// The questions of one request of Codex, which waits until all of them are answered (section 7.4).
    fn of_codex(
        &mut self,
        first: &str,
        workspace: String,
        answered: Option<i64>,
    ) -> Result<Option<AppRequest>> {
        let mut questions = Vec::new();
        for id in waits::asked_with(self.db, first)? {
            questions.extend(question::load(self.db, &id)?);
        }
        if questions.is_empty() {
            return Ok(None);
        }
        self.of_question(&questions, workspace, answered).map(Some)
    }

    /// The question of an `ask_decision`, or those of one request of Codex. They end together.
    fn of_question(
        &mut self,
        questions: &[question::Question],
        workspace: String,
        answered: Option<i64>,
    ) -> Result<AppRequest> {
        let question = &questions[0];
        let session = self.session(question.session)?;
        let agent = self.agent_of(question.session)?;
        let ended = (question.state != "pending").then(|| {
            let at = answered.unwrap_or(question.asked);
            self.question_end(question, &agent, RequestBy::Window, at)
        });
        let mut asked = Vec::with_capacity(questions.len());
        let mut is_codex = false;
        for question in questions {
            let codex = waits::of_codex(self.db, &question.id)?;
            is_codex |= codex.is_some();
            asked.push(Asked {
                secret: codex.is_some_and(|(_, secret)| secret),
                ..asked_by(question)
            });
        }
        Ok(AppRequest {
            id: question.id.clone(),
            kind: RequestKind::Question,
            via: Via::Question,
            step: self.step(&workspace, session.call.as_ref())?,
            project: workspace,
            call: session.call.clone(),
            session: Some(question.session),
            agent,
            agents: None,
            subagent: None,
            title: title_of(questions),
            at: question.asked,
            // The terminal of a conversation that the daemon has asks the same.
            place: if is_codex && session.attached {
                Where::Both
            } else {
                Where::Window
            },
            goes_on: false,
            can: if ended.is_none() {
                vec![Answer::Answer]
            } else {
                Vec::new()
            },
            offers: Vec::new(),
            modes: Vec::new(),
            detail: Detail::Question(QuestionDetail {
                questions: asked,
                why: question.why.clone(),
            }),
            state: state_of(ended.as_ref()),
            ended,
        })
    }

    fn agent_of(&self, session: i64) -> Result<String> {
        Ok(self
            .db
            .prepare_cached("SELECT actor FROM sessions WHERE id=?1")?
            .query_row([session], |r| r.get(0))
            .optional()?
            .unwrap_or_else(|| "claude-code".to_owned()))
    }

    /// How a question ended; `by` is where it was answered.
    fn question_end(
        &self,
        question: &question::Question,
        agent: &str,
        by: RequestBy,
        at: i64,
    ) -> RequestEnd {
        let (how, by, text) = match question.state.as_str() {
            "answered" => (RequestHow::Answered, by, None),
            "dismissed" => (RequestHow::Denied, by, None),
            _ => asks::said_of(why_of(self.db, &question.id)),
        };
        RequestEnd {
            at,
            how,
            by,
            text: text.unwrap_or_else(|| asks::said(RequestKind::Question, agent, how, by)),
        }
    }

    /// The questions of one call that the agent did not wait for (section 7.4), as one request that
    /// goes on with those that are open. A Run waits for the answer once the turn is over: it would
    /// end its agents before the person could say anything.
    fn of_aside(&mut self, id: String, workspace: String) -> Result<Option<AppRequest>> {
        let (questions, over) = aside::shown(self.db, &id)?;
        let Some(first) = questions.first() else {
            return Ok(None);
        };
        let session = self.session(first.session)?;
        let agent = self.agent_of(first.session)?;
        let ended = match over {
            Some(at) => {
                let by = match aside::of(self.db, &first.id)?.map(|aside| aside.by) {
                    Some(aside::By::Terminal) => RequestBy::Terminal,
                    _ => RequestBy::Window,
                };
                Some(self.question_end(first, &agent, by, at))
            }
            None => None,
        };
        let place = if session.driven {
            Where::Window
        } else if session.attached {
            Where::Both
        } else {
            Where::Terminal
        };
        Ok(Some(AppRequest {
            kind: RequestKind::Question,
            via: Via::Question,
            step: self.step(&workspace, session.call.as_ref())?,
            project: workspace,
            call: session.call.clone(),
            session: Some(first.session),
            agent,
            agents: None,
            subagent: None,
            title: title_of(&questions),
            at: first.asked,
            place,
            goes_on: !session.holds_run,
            can: if ended.is_none() && place != Where::Terminal {
                vec![Answer::Answer]
            } else {
                Vec::new()
            },
            offers: Vec::new(),
            modes: Vec::new(),
            detail: Detail::Question(QuestionDetail {
                questions: questions.iter().map(asked_by).collect(),
                why: None,
            }),
            state: state_of(ended.as_ref()),
            ended,
            id,
        }))
    }

    fn of_run(&mut self, run: &Value) -> Result<AppRequest> {
        let text = |value: &Value| value.as_str().unwrap_or("").to_owned();
        let title = text(&run["title"]);
        let workspace = text(&run["workspace"]);
        let agents = run["agents"].as_array().map_or(&[][..], Vec::as_slice);
        let id = text(&run["id"]);
        let letters: Vec<&str> = agents.iter().filter_map(|a| a["letter"].as_str()).collect();
        let sessions = sides::sessions(&sides::workers(self.db, &id, &letters)?);
        let at = self
            .verified(&id)?
            .or_else(|| run["verification"]["at"].as_i64())
            .or_else(|| run["createdAt"].as_i64())
            .unwrap_or(0);
        let ended = match run["state"].as_str() {
            Some("verified") => None,
            state => {
                let (how, text) = match state {
                    Some("approved") => (RequestHow::Allowed, None),
                    Some("superseded") => (
                        RequestHow::Answered,
                        Some(crate::coded!(
                            "ask.ended.rechecked",
                            json!({}),
                            "Checking again"
                        )),
                    ),
                    _ => (RequestHow::Denied, None),
                };
                Some(RequestEnd {
                    at: run["updatedAt"].as_i64().unwrap_or(at),
                    how,
                    by: RequestBy::Window,
                    text: text.unwrap_or_else(|| {
                        asks::said(RequestKind::Apply, "", how, RequestBy::Window)
                    }),
                })
            }
        };
        let changed = run["stale"] == json!(true);
        let blocked = (changed && ended.is_none()).then(|| {
            crate::coded!(
                "ask.blocked.changed",
                json!({}),
                "The project folder changed after the copy was made. Check again."
            )
        });
        let can = match (&ended, &blocked) {
            (Some(_), _) => Vec::new(),
            (None, Some(_)) => vec![Answer::Later],
            (None, None) => vec![Answer::Allow, Answer::Later],
        };
        let reasons = sides::reasons(self.db, &sessions)?;
        let files: Vec<AppliedFile> = run["merge"]["changes"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|file| {
                let path = text(&file["path"]);
                AppliedFile {
                    reason: reasons.get(&path).cloned(),
                    path,
                    added: count(&file["added"]),
                    removed: count(&file["removed"]),
                }
            })
            .collect();
        let paths: Vec<String> = files.iter().map(|file| file.path.clone()).collect();
        let shared = changes::shared(self.db, &id, &paths)?;
        let mut tools: Vec<String> = Vec::new();
        for tool in agents.iter().map(|a| text(&a["tool"])) {
            if !tools.contains(&tool) {
                tools.push(tool);
            }
        }
        Ok(AppRequest {
            id: id.clone(),
            kind: RequestKind::Apply,
            via: Via::Run,
            step: task::waits_at(self.db, &workspace, &id, at)?,
            project: workspace,
            call: None,
            // The work of several agents belongs to no one of them.
            session: sessions.first().copied().filter(|_| agents.len() == 1),
            agent: tools.first().cloned().unwrap_or_default(),
            agents: (agents.len() > 1).then_some(tools),
            subagent: None,
            title: crate::coded!(
                "ask.title.apply",
                json!({ "title": title }),
                format!("Apply: {title}")
            ),
            at,
            place: Where::Window,
            goes_on: false,
            can,
            offers: Vec::new(),
            modes: Vec::new(),
            detail: Detail::Apply(ApplyDetail {
                run: id,
                files,
                checks: checks(&run["verification"]),
                changed,
                shared,
                blocked,
                rest: serde_json::from_value(run["rest"].clone()).unwrap_or_default(),
            }),
            state: state_of(ended.as_ref()),
            ended,
        })
    }

    /// When a Run last got a result that can be applied. That is not when its checks passed: they can
    /// while an agent still has a turn, and without a command for them there is no such time.
    fn verified(&self, run: &str) -> Result<Option<i64>> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT at FROM coderun_events WHERE run=?1 AND kind='run.state'
                   AND json_extract(data, '$.to')='verified' ORDER BY seq DESC LIMIT 1",
            )?
            .query_row([run], |r| r.get(0))
            .optional()?)
    }

    /// The files of a Run that did not fit (section 7.14): the one that is asked about now, and those
    /// that were decided after `since`.
    fn conflicts(&self, run: &Run, since: i64, all: &mut Vec<AppRequest>) -> Result<()> {
        let gone = coderun::is_final(&run.state);
        let waits = |conflict: &Conflict| {
            conflict.choice.is_null()
                && run.merge.is_stopped()
                && run.merge.at_hand().any(|other| other == conflict)
        };
        let mut times: HashMap<&str, usize> = HashMap::new();
        for conflict in &run.merge.conflicts {
            let Some(asked) = conflict.asked else {
                continue;
            };
            // With a third agent the same file can fail to fit again. That is another request.
            let time = times.entry(&conflict.path).or_default();
            *time += 1;
            let id = match *time {
                1 => format!("{}:{}", run.id, conflict.path),
                time => format!("{}:{}#{time}", run.id, conflict.path),
            };
            let said = |at: i64, how: RequestHow, kind: RequestKind| RequestEnd {
                at,
                how,
                by: RequestBy::Window,
                text: asks::said(kind, "", how, RequestBy::Window),
            };
            let ended = match conflict.decided {
                Some(at) => Some(said(at, RequestHow::Answered, RequestKind::Conflict)),
                None if !waits(conflict) => continue,
                // The whole work was thrown away.
                None if gone => Some(said(run.updated_at, RequestHow::Denied, RequestKind::Apply)),
                None => None,
            };
            if ended.as_ref().is_none_or(|end| end.at > since) {
                all.push(self.of_conflict(id, run, conflict, asked, ended)?);
            }
        }
        Ok(())
    }

    fn of_conflict(
        &self,
        id: String,
        run: &Run,
        conflict: &Conflict,
        asked: i64,
        ended: Option<RequestEnd>,
    ) -> Result<AppRequest> {
        let versions = sides::of(run, conflict);
        let rows = sides::examples(run, &versions);
        let example = sides::in_question(&rows);
        let title = match (example, &conflict.symbol) {
            (Some(row), _) => crate::coded!(
                "ask.title.whichGives",
                json!({ "input": row.input }),
                format!("What should {} give?", row.input)
            ),
            (None, symbol) => {
                let name = match symbol {
                    Some(symbol) => format!("{symbol}()"),
                    None => conflict.path.clone(),
                };
                crate::coded!(
                    "ask.title.which",
                    json!({ "name": name }),
                    format!("Which {name}?")
                )
            }
        };
        let sides = versions
            .iter()
            .enumerate()
            .map(|(n, side)| {
                let gave = example.and_then(|row| row.sides[n]);
                Ok(ConflictSide {
                    agent: side.letter.to_owned(),
                    tools: sides::tools(side.agents.iter().copied()),
                    // A program that wrote nothing has no answer to show.
                    answer: gave
                        .map(|gave| gave.text.clone())
                        .filter(|text| !text.is_empty()),
                    says: sides::says(self.db, &run.id, side, &conflict.path)?,
                })
            })
            .collect::<Result<_>>()?;
        let agents = sides::tools(&run.agents);
        Ok(AppRequest {
            id,
            kind: RequestKind::Conflict,
            via: Via::Run,
            project: run.workspace.clone(),
            call: None,
            session: None,
            agent: agents.first().cloned().unwrap_or_default(),
            agents: Some(agents),
            subagent: None,
            step: task::waits_at(self.db, &run.workspace, &run.id, asked)?,
            title,
            at: asked,
            place: Where::Window,
            goes_on: false,
            can: if ended.is_none() {
                vec![Answer::Answer]
            } else {
                Vec::new()
            },
            offers: Vec::new(),
            modes: Vec::new(),
            detail: Detail::Conflict(ConflictDetail {
                run: run.id.clone(),
                path: conflict.path.clone(),
                sides,
                checks: checks_to_come(run),
            }),
            state: state_of(ended.as_ref()),
            ended,
        })
    }
}

/// Whether the result of a Run was there to be applied: merged, and not failed at its checks.
fn had_result(run: &Value) -> bool {
    let checks = &run["verification"];
    run["merge"]["state"] == "merged"
        && match checks["passed"].as_bool() {
            Some(passed) => passed,
            None => run["verify"].is_null(),
        }
}

/// How many checks will run on the merged result: as many as ran in the copy with the most of them.
/// 0 when the Run has no command for them, `None` when nobody counted.
fn checks_to_come(run: &Run) -> Option<u32> {
    if run.verify.is_none() {
        return Some(0);
    }
    let counted = run.agents.iter().filter_map(|agent| {
        let verify = agent.verify.as_ref()?;
        Some(verify.passed? + verify.failed.unwrap_or(0))
    });
    counted
        .max()
        .filter(|count| *count > 0)
        .and_then(|count| u32::try_from(count).ok())
}

/// Exactly the answers that work for an open request (sections 7.3 to 7.7).
fn can(kind: RequestKind, ask: Option<&Ask>, cursor: bool, offers: bool) -> Vec<Answer> {
    match kind {
        RequestKind::Question => return vec![Answer::Answer],
        RequestKind::Plan => return vec![Answer::Allow, Answer::Deny],
        _ => {}
    }
    if cursor {
        return vec![Answer::Deny, Answer::Pass];
    }
    let mut can = vec![Answer::Allow];
    if offers {
        can.push(Answer::Always);
    }
    can.push(Answer::Deny);
    if ask.is_some_and(|ask| ask.agent == "codex") {
        can.push(Answer::Terminal);
    }
    can
}

/// What a request is called that asks these.
fn title_of(questions: &[question::Question]) -> Coded {
    let asked = questions
        .iter()
        .map(|question| json!({ "question": question.question }));
    question_title(&Value::Array(asked.collect()))
}

/// A question of the engine as the card shows it.
fn asked_by(question: &question::Question) -> Asked {
    Asked {
        text: question.question.clone(),
        header: None,
        options: question
            .options
            .iter()
            .map(|option| AskedOption {
                label: option.label.clone(),
                about: option.about.clone().or_else(|| {
                    Some(option.value.clone())
                        .filter(|value| !value.is_empty() && *value != option.label)
                }),
            })
            .collect(),
        several: false,
        secret: false,
    }
}

fn asked(questions: &Value) -> Vec<Asked> {
    let text = |value: &Value| {
        value
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    questions
        .as_array()
        .into_iter()
        .flatten()
        .map(|question| Asked {
            text: text(&question["question"]).unwrap_or_default(),
            header: text(&question["header"]),
            options: question["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|option| {
                    Some(AskedOption {
                        label: text(&option["label"])?,
                        about: text(&option["description"]),
                    })
                })
                .collect(),
            several: question["multiSelect"] == json!(true),
            secret: false,
        })
        .collect()
}

/// What the checks on the merged result say.
fn checks(verification: &Value) -> Option<Coded> {
    let passed = verification["passed"].as_bool()?;
    let command = verification["command"].as_str().unwrap_or("");
    Some(match (passed, verification["testsPassed"].as_i64()) {
        (true, Some(count)) if count > 0 => crate::coded!(
            "ask.checks.tests",
            json!({ "count": count }),
            format!("{count} tests passed")
        ),
        (true, _) => crate::coded!(
            "ask.checks.passed",
            json!({ "command": command }),
            format!("{command} passed")
        ),
        (false, _) => crate::coded!(
            "ask.checks.failed",
            json!({ "command": command }),
            format!("{command} failed")
        ),
    })
}

fn why_of(db: &Connection, id: &str) -> Why {
    waits::why_of(db, id)
        .and_then(|why| Why::read(&why))
        .unwrap_or(Why::Withdrawn)
}

fn state_of(ended: Option<&RequestEnd>) -> RequestState {
    if ended.is_some() {
        RequestState::Ended
    } else {
        RequestState::Open
    }
}

fn count(value: &Value) -> u32 {
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::approval::hook_tests::{Host, bash};
    use std::time::{Duration, Instant};

    fn now() -> i64 {
        crate::transcript::now_ms()
    }

    /// Something the session said, or a prompt of the person.
    fn event(host: &Host, session: i64, kind: &str, at: i64, detail: &Value) {
        host.db(|c| {
            c.execute(
                "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files,
                   detail)
                 VALUES (?6, ?6, ?1, ?2, ?3, 'claude-code', ?4, '', '[]', ?5)",
                params![
                    host.workspace,
                    session,
                    at,
                    kind,
                    detail.to_string(),
                    record::next_seq(c)?
                ],
            )?;
            Ok(())
        });
    }

    fn said(host: &Host, session: i64, text: &str, child: Option<&str>) {
        let mut detail = json!({"kind": "message", "text": text});
        if let Some(child) = child {
            detail["subagent"] = json!(child);
        }
        event(host, session, "message", now() - 1, &detail);
    }

    /// A row whose words are a command, without the description the agent may give.
    fn plain(command: &str) -> Value {
        json!({"tool_name": "Bash", "tool_input": {"command": command}})
    }

    fn row<'a>(card: &'a Value, name: &str) -> &'a str {
        card["detail"][name]["text"].as_str().unwrap_or("")
    }

    #[test]
    fn a_plan_names_who_works_in_the_project_the_one_that_proposes_it_first() {
        let host = Host::new();
        let id = host.ask(
            7,
            "codex",
            json!({"tool_name": "Bash", "tool_input": {"command": "npm test"}}),
        );
        assert!(host.request(&id)["detail"]["agents"].is_null());
        let plan = json!({"tool_name": "ExitPlanMode", "tool_input": {"plan": "# One\n\n1. A"}});
        let id = host.ask(8, "claude-code", plan);
        let card = host.request(&id);
        assert_eq!(card["kind"], "plan");
        let agents = json!(["claude-code", "codex", "cursor"]);
        assert_eq!(card["detail"]["agents"], agents);
        host.db(|c| {
            c.execute("UPDATE called SET ended=9 WHERE agent='cursor'", [])?;
            Ok(())
        });
        let agents = json!(["claude-code", "codex"]);
        assert_eq!(host.request(&id)["detail"]["agents"], agents);
    }

    #[test]
    fn a_card_has_the_rows_of_the_contract() {
        let host = Host::new();
        let id = host.ask(7, "claude-code", bash("npm install date-fns@4"));
        let card = host.request(&id);
        assert_eq!(row(&card, "connects"), "registry.npmjs.org");
        assert_eq!(row(&card, "undo"), "Files yes, the package stays");
        assert!(row(&card, "changes").contains("package.json"), "{card}");
        assert_eq!(card["detail"]["reason"], "Synthetic");
        let risks = card["detail"]["risk"].as_array().unwrap();
        let kinds: Vec<&Value> = risks.iter().map(|risk| &risk["kind"]).collect();
        assert_eq!(kinds, ["network", "dependencies"]);
        assert_eq!(card["offers"][0]["rule"]["agent"], "*");
        assert_eq!(
            card["offers"][0]["rule"]["risk"],
            json!(["network", "dependencies"])
        );
        let id = host.ask(7, "claude-code", bash("rm package.json"));
        let card = host.request(&id);
        assert!(row(&card, "changes").contains("package.json"), "{card}");
        for unknown in ["connects", "undo", "rule"] {
            assert_eq!(card["detail"][unknown], Value::Null, "{unknown}");
        }
        // Words that cannot be read make no rule.
        let id = host.ask(7, "claude-code", bash("make $(cat target.txt)"));
        let card = host.request(&id);
        assert_eq!(card["can"], json!(["allow", "deny"]));
        assert_eq!(card["offers"], json!([]));
    }

    #[test]
    fn always_covers_a_folder_or_one_tool_of_a_server() {
        let host = Host::new();
        let file = host.repo.join("src/a.ts");
        let id = host.ask(
            7,
            "claude-code",
            json!({"tool_name": "Write", "tool_input": {"file_path": file, "content": "a\n"}}),
        );
        let card = host.request(&id);
        assert_eq!(card["offers"][0]["text"]["text"], "Edits in src/", "{card}");
        assert_eq!(row(&card, "undo"), "Yes");
        assert_eq!(card["detail"]["files"][0]["added"], 1);
        let id = host.ask(
            7,
            "claude-code",
            json!({"tool_name": "mcp__notes__add", "tool_input": {"text": "x"}}),
        );
        let card = host.request(&id);
        assert_eq!(card["offers"][0]["text"]["text"], "add of notes", "{card}");
        let rule = json!({"rule": card["offers"][0]["rule"]});
        host.decide(&id, "allowAlways", rule).unwrap();
        let other = json!({"tool_name": "mcp__notes__remove", "tool_input": {"text": "x"}});
        host.ask(7, "claude-code", other);
        let same = json!({"tool_name": "mcp__notes__add", "tool_input": {"text": "y"}});
        assert_eq!(
            host.hook(7, "claude-code", same)["decided"]["decision"],
            "allow"
        );
    }

    #[test]
    fn the_reason_is_what_the_one_that_asks_said_last_in_this_turn() {
        let host = Host::new();
        let first = host.ask(7, "claude-code", plain("make"));
        assert_eq!(host.request(&first)["detail"]["reason"], Value::Null);
        let session = host.session(&first);
        said(&host, session, "I read it. Now I build it.", None);
        said(&host, session, "Only I say this.", Some("a-1"));
        let id = host.ask(7, "claude-code", plain("make all"));
        assert_eq!(host.request(&id)["detail"]["reason"], "Now I build it.");
        let mut child = plain("make docs");
        child["agent_id"] = json!("a-1");
        child["agent_type"] = json!("Explore");
        let id = host.ask(7, "claude-code", child.clone());
        assert_eq!(host.request(&id)["detail"]["reason"], "Only I say this.");
        child["agent_id"] = json!("a-2");
        let id = host.ask(7, "claude-code", child);
        assert_eq!(host.request(&id)["detail"]["reason"], Value::Null);
        event(&host, session, "prompt", now(), &json!({"kind": "prompt"}));
        std::thread::sleep(Duration::from_millis(5));
        let id = host.ask(7, "claude-code", plain("make more"));
        assert_eq!(host.request(&id)["detail"]["reason"], Value::Null);
    }

    #[test]
    fn the_words_said_for_what_was_done_since_are_no_reason() {
        let host = Host::new();
        let session = host.session(&host.ask(7, "claude-code", plain("make")));
        let reason = |command: &str| {
            let id = host.ask(7, "claude-code", plain(command));
            host.request(&id)["detail"]["reason"].clone()
        };
        let does = |kind: &str, detail: Value| event(&host, session, kind, now(), &detail);
        let ran = |command: &str| does("command", json!({"kind": "command", "command": command}));
        let pause = || std::thread::sleep(Duration::from_millis(3));
        let mut step = 0;
        let mut says = || {
            step += 1;
            pause();
            said(&host, session, &format!("Now step {step}."), None);
            pause();
            format!("Now step {step}.")
        };

        // Reading is not yet what it spoke of, and neither is what another one does.
        let words = says();
        does("read", json!({"kind": "read", "paths": ["a.txt"]}));
        ran("cat a.txt");
        ran("Get-Content a.txt");
        does("tool", json!({"kind": "tool", "name": "WebFetch"}));
        does(
            "command",
            json!({"kind": "command", "command": "make x", "subagent": "a-1"}),
        );
        pause();
        // The request's own command is recorded before it asks.
        ran("make one");
        pause();
        assert_eq!(reason("make one"), words);
        // What is asked for next is something else.
        pause();
        assert_eq!(reason("make two"), Value::Null);

        // So is the use of the tool that asks, and the subagent it wants to start.
        let begins = json!({"kind": "subagent", "phase": "start", "agent": "a-1"});
        for (kind, detail, tool) in [
            (
                "tool",
                json!({"kind": "tool", "name": "mcp__notes__add"}),
                "mcp__notes__add",
            ),
            ("subagent", begins.clone(), "Agent"),
        ] {
            let words = says();
            does(kind, detail);
            pause();
            let asks = json!({"tool_name": tool, "tool_input": {"text": "x"}});
            let id = host.ask(7, "claude-code", asks);
            assert_eq!(host.request(&id)["detail"]["reason"], words, "{tool}");
        }

        for (kind, detail) in [
            ("command", json!({"kind": "command", "command": "npm test"})),
            ("edit", json!({"kind": "edit", "path": "a.txt"})),
            (
                "tool",
                json!({"kind": "tool", "name": "mcp__github__create_issue"}),
            ),
            ("subagent", begins),
        ] {
            let words = says();
            does(kind, detail);
            pause();
            assert_eq!(reason("make"), Value::Null, "{words} {kind}");
        }
    }

    #[test]
    fn those_that_wait_come_first_and_the_ended_go_after_four_seconds() {
        let host = Host::new();
        let first = host.ask(7, "claude-code", plain("make one"));
        std::thread::sleep(Duration::from_millis(2));
        let second = host.ask(7, "claude-code", plain("make two"));
        std::thread::sleep(Duration::from_millis(2));
        let third = host.ask(7, "claude-code", plain("make three"));
        host.decide(&first, "allow", json!({})).unwrap();
        let ids = |at: i64| -> Vec<String> {
            host.db(|c| list(c, at)).into_iter().map(|r| r.id).collect()
        };
        assert_eq!(ids(now()), [second.clone(), third.clone(), first]);
        assert_eq!(ids(now() + SHOWN), [second, third]);
    }

    #[test]
    fn a_question_of_ask_decision_is_answered_with_its_own_method() {
        let host = Host::new();
        let id = host.ask(7, "claude-code", plain("make"));
        let session = host.session(&id);
        let ask = question::Ask {
            question: "Which store?".to_owned(),
            options: vec![question::Choice {
                label: "SQLite".to_owned(),
                value: "One file".to_owned(),
                about: None,
            }],
            why: Some("Both work.".to_owned()),
            ..question::Ask::default()
        };
        let stored = host.db(|c| question::insert(c, &host.workspace, session, None, &ask, now()));
        let card = host.request(&stored.id);
        assert_eq!(
            (&card["via"], &card["kind"]),
            (&json!("question"), &json!("question"))
        );
        assert_eq!(card["can"], json!(["answer"]));
        assert_eq!(card["title"]["text"], "Which store?");
        assert_eq!(
            card["detail"]["questions"][0]["options"][0]["about"],
            "One file"
        );
        assert_eq!(card["detail"]["why"], "Both work.");
        assert_eq!(
            card["call"].as_str().unwrap().split('/').next(),
            Some("claude-code")
        );
        let at = now();
        host.db(|c| {
            c.execute(
                "UPDATE questions SET state='answered', answer='SQLite', answered=?2 WHERE id=?1",
                params![stored.id, at],
            )?;
            Ok(())
        });
        assert_eq!(
            host.request(&stored.id)["ended"]["text"]["text"],
            "Answered"
        );
    }

    fn run(host: &Host, state: &str, at: i64) {
        let base = json!({"head": "a", "commit": "b", "dirty": false, "digest": "c"});
        let merge = json!({"state": "merged", "commit": "d", "conflicts": [], "changes": [
            {"path": "src/a.ts", "status": "modified", "added": 3, "removed": 1}]});
        let verification = json!({"passed": true, "command": "npm test", "exitCode": 0,
            "output": "", "at": at, "testsPassed": 52, "testsFailed": 0});
        host.db(|c| {
            c.execute(
                "INSERT OR REPLACE INTO coderuns(id, number, workspace, title, task, task_sha256,
                   base, state, stage, hold, interrupted, merge, verification, created_at,
                   updated_at, last_event, seq)
                 VALUES ('run-1', 1, ?1, 'Refunds', 't', 's', ?2, ?3, 'review', 0, 0, ?4, ?5, ?6,
                   ?6, 0, 900)",
                params![
                    host.workspace,
                    base.to_string(),
                    state,
                    merge.to_string(),
                    verification.to_string(),
                    at
                ],
            )?;
            Ok(())
        });
    }

    #[test]
    fn a_verified_run_waits_to_be_applied() {
        let host = Host::new();
        let at = now();
        run(&host, "working", at);
        assert_eq!(host.requests(), Vec::<Value>::new());
        run(&host, "verified", at);
        let card = host.request("run-1");
        assert_eq!(
            (&card["via"], &card["kind"]),
            (&json!("run"), &json!("apply"))
        );
        assert_eq!(card["can"], json!(["allow", "later"]));
        assert_eq!(card["title"]["text"], "Apply: Refunds");
        assert_eq!(
            card["detail"]["files"],
            json!([{"path": "src/a.ts", "added": 3, "removed": 1, "reason": null}])
        );
        assert_eq!(row(&card, "checks"), "52 tests passed");
        run(&host, "approved", at);
        let card = host.request("run-1");
        assert_eq!(card["ended"]["text"]["text"], "Applied");
        assert_eq!(card["can"], json!([]));
    }

    /// The checks of a merged result can pass while an agent still has a turn, and a result that was
    /// taken back can stand again.
    #[test]
    fn a_result_waits_since_it_can_be_applied_and_not_since_its_checks() {
        let host = Host::new();
        let at = now() - 600_000;
        run(&host, "verified", at);
        assert_eq!(host.request("run-1")["at"], at);
        host.db(|c| {
            let states = [
                ("verified", 60_000),
                ("running", 90_000),
                ("verified", 300_000),
            ];
            for (seq, (to, after)) in (1..).zip(states) {
                c.execute(
                    "INSERT INTO coderun_events(run, seq, at, kind, data)
                     VALUES ('run-1', ?1, ?2, 'run.state', ?3)",
                    params![seq, at + after, json!({ "to": to }).to_string()],
                )?;
            }
            Ok(())
        });
        assert_eq!(host.request("run-1")["at"], at + 300_000);
    }

    /// Section 16.2: 5 ms with 50 requests and 50,000 events. The time of a build without
    /// optimization says nothing about that, so there the events may only not count: the list reads
    /// none of them but the last words before each request.
    #[test]
    fn the_list_stays_fast_in_a_long_journal() {
        let host = Host::new();
        let first = host.ask(100, "claude-code", plain("make 0"));
        for n in 1..50 {
            let command = format!("npm install package-{n}");
            host.ask(100 + n, "claude-code", plain(&command));
        }
        let fastest = || {
            (0..20)
                .map(|_| {
                    let began = Instant::now();
                    assert_eq!(host.db(|c| list(c, now())).len(), 50);
                    began.elapsed()
                })
                .min()
                .unwrap()
        };
        let empty = fastest();
        let session = host.session(&first);
        host.db(|c| {
            c.execute(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50000)
                 INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files,
                   detail)
                 SELECT 100000+i, 100000+i, ?1, ?2, ?3-120000+i, 'claude-code',
                   CASE WHEN i%5=0 THEN 'message' ELSE 'command' END, '', '[]',
                   json_object('kind', 'message', 'text', 'Step ' || i || ' is done.')
                 FROM n",
                params![host.workspace, session, now()],
            )?;
            Ok(())
        });
        let mut long = fastest();
        // Other tests run beside this one. A burst of theirs is over soon, a list that grows is not.
        for _ in 0..5 {
            if long < empty * 2 {
                break;
            }
            long = long.min(fastest());
        }
        println!("50 requests: {empty:?}, with 50,000 events: {long:?}");
        assert_eq!(
            host.request(&first)["detail"]["reason"],
            "Step 50000 is done."
        );
        assert!(long < empty * 2, "{empty:?} {long:?}");
        if !cfg!(debug_assertions) {
            assert!(long < Duration::from_millis(5), "{long:?}");
        }
    }
}
