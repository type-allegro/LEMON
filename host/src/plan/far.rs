//! One plan over two computers (docs/inside.md section 9.3): where the plan of a repository lives, the
//! calls of plan tools that wait here until a window carries them there, the tools for a conversation of
//! another computer, and a plan that gives way.
//!
//! An agent is never kept: whatever becomes of its call on the way, it has an answer after 25 s, and
//! after 5 s when nobody carries. These 5 s stand still while the computer of the plan cannot ask.
use super::{Who, known_project, store, todo};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    app::{
        self,
        callfile::{AGENTS, valid_conversation},
        model::{agent_name, call_id},
        projects, state,
        store::{set_setting, setting},
    },
    coded,
    coded::Coded,
    domain::valid_id,
    journal::{Shared, internal},
    mcp::plans,
    pair::{self, room},
    rpc::{call, unsupported_method},
    wire::{Identity, Role, ref_of},
};
use anyhow::Result;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

/// The methods of this module.
pub const METHODS: [&str; 4] = ["plan.carried", "plan.carry", "plan.far", "plan.yield"];

/// The settings that keep where the plans of repositories live, and what other computers are called.
const PLACES: &str = "farPlans";
const NAMES: &str = "farNames";

/// Calls that wait here at once. The next one is refused.
const MOST: usize = 64;
/// Repositories that one question names at most.
const NAMED: usize = 1000;
/// What a call may weigh, and what one answer gives out: a frame holds 16 MiB.
const LARGEST: usize = 4 * 1024 * 1024;
const GIVEN: usize = 8 * 1024 * 1024;
/// How long `plan.carry` waits at most. A question whose window is gone keeps its place so long and can
/// get a call that nobody carries. A paired computer asks one thing at a time (docs/remote.md section 3).
const LONGEST: Duration = Duration::from_secs(5);
const LONGEST_FAR: Duration = Duration::from_secs(1);
/// How long git may read which repository a folder is of. It is known from before as a rule.
const READING: Duration = Duration::from_secs(2);

/// How long a call waits.
#[derive(Debug, Clone, Copy)]
struct Times {
    /// For somebody who carries it.
    carrier: Duration,
    /// What is left of it at least after a long request of its computer: two rounds of the window there.
    rounds: Duration,
    /// For its answer, from its beginning on.
    answer: Duration,
    /// Until it is given out again when no answer came.
    again: Duration,
}

const TIMES: Times = Times {
    carrier: Duration::from_secs(5),
    rounds: Duration::from_secs(1),
    answer: Duration::from_secs(25),
    again: Duration::from_secs(20),
};

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

fn bad(said: &str) -> ApiError {
    fail(ErrorKind::Invalid, said)
}

// ------------------------------------------------------------------------------ the methods

/// Another computer, as a host names it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Far {
    computer: String,
    name: String,
}

/// Where the plan of a repository lives.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Lives {
    repo: String,
    computer: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Carry {
    plans: Vec<Lives>,
    wait: Option<u64>,
}

#[derive(Serialize)]
struct Given {
    calls: Vec<Call>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Carried {
    id: String,
    answer: Answer,
}

/// What came back for a call: what the tool says there, or why there is nothing.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Answer {
    Result(Value),
    Refused(Coded),
}

/// A conversation of another computer.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stranger {
    agent: String,
    conversation: String,
    title: String,
    computer: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct There {
    repo: String,
    tool: String,
    args: Value,
    from: Stranger,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Yield {
    project: String,
    to: Far,
    change: String,
}

/// Runs a method of `METHODS`. `asker` is the `ref` of the paired computer that asks, `None` for a
/// window of this one.
pub fn call_method(
    shared: &Shared,
    method: &str,
    params: &Value,
    now: i64,
    asker: Option<&str>,
) -> ApiResult<Value> {
    match method {
        "plan.carry" => call(params, |p: Carry| {
            keep(shared, &p.plans)?;
            let longest = asker.map_or(LONGEST, |_| LONGEST_FAR);
            let wait = Duration::from_millis(p.wait.unwrap_or(0)).min(longest);
            Ok(Given {
                calls: of(shared.root()).give(&p.plans, wait),
            })
        }),
        "plan.carried" => call(params, |p: Carried| {
            carry_back(shared, &p.id, p.answer).map(|()| json!({}))
        }),
        "plan.far" => call(params, |p: There| do_here(shared, &p, now)),
        "plan.yield" => call(params, |p: Yield| {
            if asker.is_some_and(|asker| asker != p.to.computer) {
                return Err(another());
            }
            give_way(shared, &p, params, now)
        }),
        _ => unsupported_method(method, params, &[]),
    }
}

/// Checks the `ref` and the name of a computer.
fn check(computer: &str, name: &str) -> ApiResult<()> {
    if !room::is_computer(computer) {
        return Err(bad("computer must be the ref of a paired computer."));
    }
    match pair::check_label(name) {
        Ok(label) if label == name => Ok(()),
        _ => Err(bad("name must be the name of a paired computer.")),
    }
}

fn check_repo(repo: &str) -> ApiResult<()> {
    if projects::is_commit(repo) {
        Ok(())
    } else {
        Err(bad("repo must be the name of a commit."))
    }
}

// ------------------------------------------------------------------------------ where a plan lives

/// Where the plan of a repository lives, as it is kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Place {
    computer: String,
    name: String,
    /// Whether this computer was paired with it when that was said. The window of a third computer can
    /// carry to one that this one never met.
    paired: bool,
}

impl Place {
    fn new(root: &Path, computer: &str, name: &str) -> Self {
        Self {
            computer: computer.to_owned(),
            name: name.to_owned(),
            paired: is_paired(root, computer),
        }
    }

    /// Whether it counts still. The person who removes a computer leaves no conversation without a plan.
    fn stands(&self, root: &Path) -> bool {
        !self.paired || is_paired(root, &self.computer)
    }
}

/// By repository.
type Places = BTreeMap<String, Place>;

/// Whether `computer` is paired in either direction: its key has the same digits in both folders.
fn is_paired(root: &Path, computer: &str) -> bool {
    let digits = computer.trim_start_matches("h-");
    root.join("hosts").join(format!("h-{digits}.json")).exists()
        || root.join("peers").join(format!("c-{digits}.json")).exists()
}

fn places(db: &Connection) -> Result<Places> {
    Ok(setting(db, PLACES)?.unwrap_or_default())
}

/// The names of other computers whose conversations worked in a plan here, by their `ref`.
pub(crate) fn names(db: &Connection) -> Result<BTreeMap<String, String>> {
    Ok(setting(db, NAMES)?.unwrap_or_default())
}

/// The `ref` of this computer.
fn own_ref(shared: &Shared) -> ApiResult<String> {
    let identity = Identity::made(shared.root()).map_err(internal)?;
    Ok(ref_of(Role::Host, &identity.public))
}

/// Keeps where the plans live as the window that asks sees it. A repository that it does not name stays
/// as it was, for the computer of its plan can be away. A plan of this computer lives nowhere else.
fn keep(shared: &Shared, plans: &[Lives]) -> ApiResult<()> {
    if plans.len() > NAMED {
        return Err(bad("plans must name at most 1000 repositories."));
    }
    for one in plans {
        check_repo(&one.repo)?;
        check(&one.computer, &one.name)?;
    }
    let (root, own) = (shared.root(), own_ref(shared)?);
    let said: Vec<(&Lives, Place)> = plans
        .iter()
        .map(|one| (one, Place::new(root, &one.computer, &one.name)))
        .collect();
    shared.with(|j| {
        let before = places(j.db()).map_err(internal)?;
        let mut kept = before.clone();
        for (Lives { repo, computer, .. }, place) in &said {
            if *computer == own {
                kept.remove(repo);
            } else {
                kept.insert(repo.clone(), place.clone());
            }
        }
        if kept == before {
            return Ok(());
        }
        kept.retain(|_, place| place.stands(root));
        j.transact(|c| set_setting(c, PLACES, &kept))
            .map_err(internal)
    })?;
    of(root).moved(plans);
    Ok(())
}

/// The plan of `repo` is not on `computer` any more.
fn forget(shared: &Shared, repo: &str, computer: &str) -> ApiResult<()> {
    shared.with(|j| {
        let mut kept = places(j.db()).map_err(internal)?;
        if kept
            .get(repo)
            .is_none_or(|place| place.computer != computer)
        {
            return Ok(());
        }
        kept.remove(repo);
        j.transact(|c| set_setting(c, PLACES, &kept))
            .map_err(internal)
    })
}

fn root_of(db: &Connection, workspace: &str) -> ApiResult<String> {
    known_project(db, workspace)?;
    db.query_row(
        "SELECT root FROM workspaces WHERE id=?1",
        [workspace],
        |r| r.get(0),
    )
    .map_err(internal)
}

/// The repository of the project and the computer its plan lives on, `None` when that is here: it has a
/// plan of its own, or nobody knows of another one.
fn elsewhere(shared: &Shared, workspace: &str) -> ApiResult<Option<Lives>> {
    let known = shared.with(|j| {
        let places = places(j.db()).map_err(internal)?;
        if places.is_empty() || store::has_own(j.db(), workspace).map_err(internal)? {
            return Ok(None);
        }
        Ok(Some((root_of(j.db(), workspace)?, places)))
    })?;
    let Some((root, mut places)) = known else {
        return Ok(None);
    };
    Ok(projects::repo(&root, READING).and_then(|repo| {
        let place = places.remove(&repo)?;
        place.stands(shared.root()).then_some(Lives {
            repo,
            computer: place.computer,
            name: place.name,
        })
    }))
}

// ------------------------------------------------------------------------------ a call that waits

/// The conversation that calls.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Caller {
    agent: String,
    conversation: String,
    title: String,
}

/// A call as it is given out. Its `id` is the one the agent's server gave it, so that a call which
/// reaches this host twice, or the one after it, is done once there.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Call {
    id: String,
    repo: String,
    tool: String,
    args: Value,
    from: Caller,
}

impl Call {
    /// Whether `other` is this call, sent again. The conversation can have got a title in between.
    fn says(&self, other: &Self) -> bool {
        let (from, again) = (&self.from, &other.from);
        self.tool == other.tool
            && self.args == other.args
            && from.agent == again.agent
            && from.conversation == again.conversation
    }
}

/// The time a call has for somebody who carries it. It stands while a request of the computer it goes to
/// is in service here: the channel serves one at a time (docs/remote.md section 3), so the window there
/// cannot ask for the call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Clock {
    left: Duration,
    runs: bool,
    /// Since when it runs, or stands.
    since: Instant,
}

impl Clock {
    /// What is left at `now`. While it stands, only the time for the answer ends the wait.
    fn left(&self, now: Instant) -> Duration {
        if self.runs {
            self.left
                .saturating_sub(now.saturating_duration_since(self.since))
        } else {
            Duration::MAX
        }
    }

    /// Lets it run or stand from `now` on. When it runs again, `rounds` are left at least, but no more
    /// than it stood: else a window that carries nothing would keep the agent with its short requests.
    fn turn(&mut self, runs: bool, rounds: Duration, now: Instant) {
        if self.runs == runs {
            return;
        }
        let stood = now.saturating_duration_since(self.since);
        self.left = if runs {
            self.left.max(rounds.min(stood))
        } else {
            self.left(now)
        };
        self.runs = runs;
        self.since = now;
    }
}

struct Waiting {
    call: Call,
    size: usize,
    /// Where it goes.
    computer: String,
    name: String,
    since: Instant,
    carrier: Clock,
    /// When it was given out last.
    given: Option<Instant>,
    answer: Option<Answer>,
    /// How many agents' calls wait for it: one that was sent again waits beside the first.
    held: usize,
}

/// The calls that wait, and who cannot ask for them now, under one lock.
#[derive(Default)]
struct Kept {
    waiting: Vec<Waiting>,
    /// The paired computers with a request in service here, each as often as it has one: the host can
    /// still be busy with one of a link that is gone.
    served: Vec<String>,
}

impl Kept {
    /// Lets the clock of each call run or stand, as its computer can ask for it or not.
    fn turn(&mut self, rounds: Duration) {
        let now = Instant::now();
        for one in &mut self.waiting {
            let runs = !self.served.contains(&one.computer);
            one.carrier.turn(runs, rounds, now);
        }
    }
}

/// The calls that wait in one host.
struct Calls {
    kept: Mutex<Kept>,
    /// Rung when a call came, was given out or was answered, and when its computer can ask again.
    bell: Condvar,
    times: Times,
}

/// The calls of the hosts of this process by root: tests run several.
static HOSTS: Mutex<Vec<(PathBuf, Arc<Calls>)>> = Mutex::new(Vec::new());

/// The waiting calls of the host of `root`.
fn of(root: &Path) -> Arc<Calls> {
    let mut hosts = lock(&HOSTS);
    if let Some((_, found)) = hosts.iter().find(|(r, _)| r == root) {
        return Arc::clone(found);
    }
    let calls = Arc::new(Calls::new(TIMES));
    hosts.push((root.to_path_buf(), Arc::clone(&calls)));
    calls
}

impl Calls {
    fn new(times: Times) -> Self {
        Self {
            kept: Mutex::default(),
            bell: Condvar::new(),
            times,
        }
    }

    /// Waits until somebody carried the call to `name`, the `computer` of the plan, and brought what the
    /// tool says there.
    fn wait(&self, call: Call, (computer, name): (&str, &str)) -> ApiResult<Value> {
        let id = call.id.clone();
        let size = call.args.to_string().len();
        let mut kept = lock(&self.kept);
        match kept.waiting.iter_mut().find(|one| one.call.id == id) {
            Some(one) if one.call.says(&call) => one.held += 1,
            Some(_) => {
                return Err(fail(
                    ErrorKind::Conflict,
                    "The change ID was used with different content.",
                ));
            }
            None => {
                if size > LARGEST {
                    return Err(refuse(ErrorKind::Conflict, too_large(name)));
                }
                if kept.waiting.len() >= MOST {
                    return Err(refuse(ErrorKind::Conflict, too_many(name)));
                }
                let now = Instant::now();
                let carrier = Clock {
                    left: self.times.carrier,
                    runs: !kept.served.iter().any(|served| served == computer),
                    since: now,
                };
                kept.waiting.push(Waiting {
                    call,
                    size,
                    computer: computer.to_owned(),
                    name: name.to_owned(),
                    since: now,
                    carrier,
                    given: None,
                    answer: None,
                    held: 1,
                });
                self.bell.notify_all();
            }
        }
        loop {
            // It stays in the list as long as somebody waits for it. Whatever happens, an agent is told
            // to go on (section 8.5 of docs/desktop.md).
            let at = kept.waiting.iter().position(|one| one.call.id == id);
            let Some(at) = at else {
                return Err(refuse(ErrorKind::Conflict, silent(name)));
            };
            let one = &mut kept.waiting[at];
            let mut left = self.times.answer.saturating_sub(one.since.elapsed());
            if one.given.is_none() {
                left = left.min(one.carrier.left(Instant::now()));
            }
            if one.answer.is_none() && !left.is_zero() {
                kept = self
                    .bell
                    .wait_timeout(kept, left)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0;
                continue;
            }
            let answer = one.answer.clone();
            let why = match one.given {
                None => away(&one.name),
                Some(_) => silent(&one.name),
            };
            one.held -= 1;
            if one.held == 0 {
                kept.waiting.remove(at);
            }
            return match answer {
                Some(Answer::Result(said)) => Ok(said),
                Some(Answer::Refused(why)) => Err(refuse(ErrorKind::Conflict, why)),
                None => Err(refuse(ErrorKind::Conflict, why)),
            };
        }
    }

    /// Gives out the calls that go where `plans` says that their plans live, after at most `wait` when
    /// there is none.
    fn give(&self, plans: &[Lives], wait: Duration) -> Vec<Call> {
        let until = Instant::now() + wait;
        let mut kept = lock(&self.kept);
        loop {
            let now = Instant::now();
            let mut calls = Vec::new();
            let mut next = until;
            let mut weight = 0;
            for one in kept.waiting.iter_mut().filter(|one| one.answer.is_none()) {
                let goes = |to: &Lives| to.repo == one.call.repo && to.computer == one.computer;
                if !plans.iter().any(goes) {
                    continue;
                }
                let again = one.given.map(|given| given + self.times.again);
                if let Some(again) = again.filter(|again| *again > now) {
                    next = next.min(again);
                } else if calls.is_empty() || weight + one.size <= GIVEN {
                    weight += one.size;
                    one.given = Some(now);
                    calls.push(one.call.clone());
                }
            }
            if !calls.is_empty() {
                // Those who wait for them have more time from now on.
                self.bell.notify_all();
                return calls;
            }
            if now >= until {
                return calls;
            }
            kept = self
                .bell
                .wait_timeout(kept, next.saturating_duration_since(now))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    /// The repository of a call that waits and the computer it goes to.
    fn goes_to(&self, id: &str) -> Option<(String, String)> {
        let kept = lock(&self.kept);
        let one = kept.waiting.iter().find(|one| one.call.id == id)?;
        Some((one.call.repo.clone(), one.computer.clone()))
    }

    /// The first answer counts. One for a call nobody waits for any more is no error.
    fn answer(&self, id: &str, answer: Answer) {
        let mut kept = lock(&self.kept);
        if let Some(one) = kept.waiting.iter_mut().find(|one| one.call.id == id) {
            one.answer.get_or_insert(answer);
            self.bell.notify_all();
        }
    }

    /// The calls that wait go where their plans are said to live now.
    fn moved(&self, plans: &[Lives]) {
        let mut kept = lock(&self.kept);
        for one in &mut kept.waiting {
            if let Some(to) = plans.iter().find(|to| to.repo == one.call.repo) {
                one.computer.clone_from(&to.computer);
                one.name.clone_from(&to.name);
            }
        }
        kept.turn(self.times.rounds);
        self.bell.notify_all();
    }

    fn serves(&self, computer: &str) {
        let mut kept = lock(&self.kept);
        kept.served.push(computer.to_owned());
        kept.turn(self.times.rounds);
    }

    fn served(&self, computer: &str) {
        let mut kept = lock(&self.kept);
        if let Some(at) = kept.served.iter().position(|served| served == computer) {
            kept.served.swap_remove(at);
        }
        kept.turn(self.times.rounds);
        // Those who wait have less time from now on.
        self.bell.notify_all();
    }
}

/// A request of the paired `computer` is in service in the host of `root` from now on, until `served`.
pub fn serves(root: &Path, computer: &str) {
    of(root).serves(computer);
}

/// The request is over, however it ended.
pub fn served(root: &Path, computer: &str) {
    of(root).served(computer);
}

fn away(name: &str) -> Coded {
    coded!(
        "plan.refused.farAway",
        json!({ "name": name }),
        format!(
            "The plan of this project is on {name}, and LEMON there cannot be reached now, so nothing \
             was read or recorded. Go on with the task and report again later."
        )
    )
}

fn silent(name: &str) -> Coded {
    coded!(
        "plan.refused.farSilent",
        json!({ "name": name }),
        format!(
            "The plan of this project is on {name}, and LEMON there did not answer in time, so it is \
             not known whether this was recorded. Go on with the task and report again later."
        )
    )
}

fn too_many(name: &str) -> Coded {
    coded!(
        "plan.refused.farMany",
        json!({ "name": name }),
        format!(
            "The plan of this project is on {name}, and too many calls wait for LEMON there, so nothing \
             was read or recorded. Go on with the task and report again later."
        )
    )
}

fn too_large(name: &str) -> Coded {
    coded!(
        "plan.refused.farLarge",
        json!({ "name": name }),
        format!(
            "The plan of this project is on {name}, and this is too large to be sent there, so nothing \
             was recorded. Send less at once."
        )
    )
}

/// The answer of a plan tool that the conversation `who` (agent, ID) calls and whose plan lives on
/// another computer. `None` when the plan is here, or there is none.
pub(crate) fn carried(
    shared: &Shared,
    who: (&str, &str),
    (tool, arguments, change): (&str, &Value, &str),
    now: i64,
) -> ApiResult<Option<Value>> {
    let workspace = super::project_of(shared, who, now)?;
    let Some(plan) = elsewhere(shared, &workspace)? else {
        return Ok(None);
    };
    if !valid_id(change) {
        return Err(bad("The change ID is not valid."));
    }
    let title = shared.with(|j| title_of(j.db(), who).map_err(internal))?;
    let call = Call {
        id: change.to_owned(),
        repo: plan.repo,
        tool: tool.to_owned(),
        args: arguments.clone(),
        from: Caller {
            agent: who.0.to_owned(),
            conversation: who.1.to_owned(),
            title,
        },
    };
    of(shared.root())
        .wait(call, (&plan.computer, &plan.name))
        .map(Some)
}

fn title_of(db: &Connection, who: (&str, &str)) -> Result<String> {
    match todo::session_of(db, who)? {
        Some(session) => state::title_of(db, session),
        None => Ok(agent_name(who.0).to_owned()),
    }
}

/// What an answer of a plan tool can have. A request for the person is one of the computer that made it.
const PARTS: [&str; 3] = ["text", "error", "plan"];

fn is_text(part: Option<&Value>) -> bool {
    part.is_some_and(Value::is_string)
}

/// `plan.carried`: the agent that waits gets the answer as it is.
fn carry_back(shared: &Shared, id: &str, mut answer: Answer) -> ApiResult<()> {
    let calls = of(shared.root());
    match &mut answer {
        Answer::Result(said) => {
            let Some(said) = said.as_object_mut().filter(|said| {
                ["text", "error"]
                    .iter()
                    .any(|part| is_text(said.get(*part)))
            }) else {
                return Err(bad("result must be the answer of a plan tool."));
            };
            said.retain(|part, _| PARTS.contains(&part.as_str()));
        }
        // From the next call on it is a project without a plan, as before.
        Answer::Refused(why) if why.code == NOT_THERE => {
            if let Some((repo, computer)) = calls.goes_to(id) {
                forget(shared, &repo, &computer)?;
            }
        }
        Answer::Refused(_) => {}
    }
    calls.answer(id, answer);
    Ok(())
}

// ------------------------------------------------------------------------------ for another computer

/// A paired computer says of its own plan that it counts, and of no other one.
fn another() -> ApiError {
    refuse(
        ErrorKind::Conflict,
        coded!(
            "plan.refused.farOther",
            json!({}),
            "A paired computer can only choose its own plan in place of this one."
        ),
    )
}

/// The code of `not_there`.
const NOT_THERE: &str = "plan.refused.farNone";

fn not_there() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "plan.refused.farNone",
            json!({}),
            "The computer that was asked has no plan of this repository, so nothing was read or \
             recorded. Go on with the task."
        ),
    )
}

/// `plan.far`: a plan tool of a conversation of another computer, in the plan of the project here. What
/// it reports is a claim of that conversation, which the plan names `<agent>/<conversation>@<computer>`.
fn do_here(shared: &Shared, p: &There, now: i64) -> ApiResult<Value> {
    let Stranger {
        agent,
        conversation,
        title,
        computer,
        name,
    } = &p.from;
    check_repo(&p.repo)?;
    check(computer, name)?;
    if !plans::TOOLS.contains(&p.tool.as_str()) {
        return Err(bad("tool must be get_plan, set_plan or report_progress."));
    }
    if !AGENTS.contains(&agent.as_str()) || !valid_conversation(conversation) || title.len() > 4000
    {
        return Err(bad("from must be a conversation of an agent."));
    }
    if !valid_id(&p.change) {
        return Err(bad("The change ID is not valid."));
    }
    let Some(project) = project_with_plan(shared, &p.repo)? else {
        return Err(not_there());
    };
    shared.with(|j| {
        let mut names = names(j.db()).map_err(internal)?;
        if names.get(computer) == Some(name) {
            return Ok(());
        }
        names.insert(computer.clone(), name.clone());
        j.transact(|c| set_setting(c, NAMES, &names))
            .map_err(internal)
    })?;
    let stranger = Who::There {
        project: &project,
        name: &format!("{}@{computer}", call_id(agent, conversation)),
    };
    plans::run_for(shared, stranger, (&p.tool, &p.args, &p.change), now)
}

/// The project here with a plan of the repository. Of two clones it is the one whose plan is worked on.
fn project_with_plan(shared: &Shared, repo: &str) -> ApiResult<Option<String>> {
    let projects = shared.with(|j| store::with_plans(j.db()).map_err(internal))?;
    let until = Instant::now() + READING;
    let left = || until.saturating_duration_since(Instant::now());
    let mut projects = projects.into_iter();
    let found = projects.find(|(_, root)| projects::repo(root, left()).as_deref() == Some(repo));
    Ok(found.map(|(project, _)| project))
}

/// `plan.yield`: the plan of the project is kept as replaced, and the conversations here report to the
/// other computer from now on.
fn give_way(shared: &Shared, p: &Yield, params: &Value, now: i64) -> ApiResult<Value> {
    let Far { computer, name } = &p.to;
    check(computer, name)?;
    let root = shared.with(|j| root_of(j.db(), &p.project))?;
    let repo = projects::repo(&root, READING);
    let own = own_ref(shared)?;
    let place = Place::new(shared.root(), computer, name);
    let answer = shared.with(|j| {
        app::once_in(j, "plan.yield", &p.change, params, now, |j| {
            let Some(repo) = &repo else {
                return Err(refuse(
                    ErrorKind::Conflict,
                    coded!(
                        "plan.refused.farNoRepository",
                        json!({}),
                        "This project has no repository with a commit, so its plan cannot be on another \
                         computer."
                    ),
                ));
            };
            if !place.paired || *computer == own {
                return Err(refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "plan.refused.farUnpaired",
                        json!({ "name": name }),
                        format!("This computer is not paired with {name}.")
                    ),
                ));
            }
            j.transact(|c| {
                store::give_way(c, &p.project, now)?;
                let mut kept = places(c)?;
                kept.insert(repo.clone(), place.clone());
                set_setting(c, PLACES, &kept)
            })
            .map_err(internal)?;
            Ok(json!({}))
        })
    })?;
    if let Some(repo) = repo {
        of(shared.root()).moved(&[Lives {
            repo,
            computer: computer.clone(),
            name: name.clone(),
        }]);
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    /// As `TIMES`, in hundredths.
    const QUICK: Times = Times {
        carrier: Duration::from_millis(50),
        rounds: Duration::from_millis(10),
        answer: Duration::from_millis(250),
        again: Duration::from_millis(200),
    };
    /// What a busy computer may take on top of it.
    const SLACK: Duration = Duration::from_millis(400);
    const REPO: &str = "0123456789012345678901234567890123456789";
    const DESK: (&str, &str) = ("h-00000000000000aa", "desktop");

    fn report(id: &str, step: &str) -> Call {
        Call {
            id: id.to_owned(),
            repo: REPO.to_owned(),
            tool: "report_progress".to_owned(),
            args: json!({ "changes": [{ "op": "done", "step": step }] }),
            from: Caller {
                agent: "codex".to_owned(),
                conversation: "c-1".to_owned(),
                title: "Codex".to_owned(),
            },
        }
    }

    fn lives((computer, name): (&str, &str)) -> [Lives; 1] {
        [Lives {
            repo: REPO.to_owned(),
            computer: computer.to_owned(),
            name: name.to_owned(),
        }]
    }

    fn told(text: &str) -> Answer {
        Answer::Result(json!({ "text": text }))
    }

    fn code(refused: ApiResult<Value>) -> String {
        refused.unwrap_err().coded.unwrap().code
    }

    /// Calls until one is given out, at most for a second.
    fn given(calls: &Calls) -> Vec<Call> {
        calls.give(&lives(DESK), Duration::from_secs(1))
    }

    #[test]
    fn a_call_nobody_takes_ends_early_and_one_nobody_answers_ends_late() {
        // The answer may take longer than giving the call out again by what a busy computer is late:
        // else the agent could give up before the call is given out the second time.
        let answer = QUICK.again + SLACK;
        let calls = Calls::new(Times { answer, ..QUICK });
        let began = Instant::now();
        assert_eq!(
            code(calls.wait(report("a", "one"), DESK)),
            "plan.refused.farAway"
        );
        let took = began.elapsed();
        assert!(
            took >= QUICK.carrier && took < QUICK.carrier + SLACK,
            "{took:?}"
        );
        thread::scope(|scope| {
            let began = Instant::now();
            let agent = scope.spawn(|| calls.wait(report("b", "one"), DESK));
            assert_eq!(given(&calls), [report("b", "one")]);
            // It is given out again, once, after the time an answer may take.
            assert_eq!(calls.give(&lives(DESK), Duration::ZERO), []);
            let again = given(&calls);
            let took = began.elapsed();
            assert_eq!(again, [report("b", "one")]);
            assert!(took >= QUICK.again, "{took:?}");
            assert_eq!(code(agent.join().unwrap()), "plan.refused.farSilent");
            let took = began.elapsed();
            assert!(took >= answer && took < answer + SLACK, "{took:?}");
        });
        assert!(lock(&calls.kept).waiting.is_empty());
        calls.answer("b", told("late"));
    }

    /// A request of 8 s, in tenths: a call that nobody can ask for would end within it.
    const LONG: Duration = Duration::from_millis(800);
    /// As `TIMES` in tenths, with a longer time for the answer.
    const PATIENT: Times = Times {
        carrier: Duration::from_millis(500),
        rounds: Duration::from_millis(100),
        answer: Duration::from_secs(20),
        again: Duration::from_secs(20),
    };

    /// Until `count` calls wait.
    fn wait_for(calls: &Calls, count: usize) {
        while lock(&calls.kept).waiting.len() < count {
            thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn a_call_waits_through_a_request_of_its_computer_and_is_carried_after_it() {
        let calls = Calls::new(PATIENT);
        thread::scope(|scope| {
            let before = scope.spawn(|| calls.wait(report("a", "one"), DESK));
            wait_for(&calls, 1);
            calls.serves(DESK.0);
            // One comes in the middle of it.
            let within = scope.spawn(|| calls.wait(report("b", "two"), DESK));
            wait_for(&calls, 2);
            thread::sleep(LONG);
            assert!(!before.is_finished() && !within.is_finished());
            calls.served(DESK.0);
            assert_eq!(given(&calls), [report("a", "one"), report("b", "two")]);
            for id in ["a", "b"] {
                calls.answer(id, told(id));
            }
            assert_eq!(before.join().unwrap().unwrap(), json!({ "text": "a" }));
            assert_eq!(within.join().unwrap().unwrap(), json!({ "text": "b" }));
        });
        assert!(lock(&calls.kept).served.is_empty());
    }

    #[test]
    fn a_call_that_nobody_takes_after_the_request_ends_with_what_was_left() {
        let calls = Calls::new(PATIENT);
        thread::scope(|scope| {
            let began = Instant::now();
            let agent = scope.spawn(|| calls.wait(report("a", "one"), DESK));
            wait_for(&calls, 1);
            // Two at once: the host goes on with one of a link that is gone.
            calls.serves(DESK.0);
            calls.serves(DESK.0);
            calls.served(DESK.0);
            thread::sleep(LONG);
            assert!(!agent.is_finished());
            calls.served(DESK.0);
            assert_eq!(code(agent.join().unwrap()), "plan.refused.farAway");
            let took = began.elapsed();
            let least = LONG + PATIENT.carrier;
            assert!(took >= least && took < least * 3, "{took:?}");
        });
    }

    #[test]
    fn a_request_of_another_computer_does_not_stop_the_clock_of_a_call() {
        let studio = ("h-00000000000000bb", "studio");
        let calls = Calls::new(QUICK);
        calls.serves(studio.0);
        let began = Instant::now();
        assert_eq!(
            code(calls.wait(report("a", "one"), DESK)),
            "plan.refused.farAway"
        );
        let took = began.elapsed();
        assert!(
            took >= QUICK.carrier && took < QUICK.carrier + SLACK,
            "{took:?}"
        );
        // It stands and runs with the computer that a call goes to now.
        let calls = Calls::new(PATIENT);
        calls.serves(DESK.0);
        let began = Instant::now();
        thread::scope(|scope| {
            let agent = scope.spawn(|| calls.wait(report("b", "one"), DESK));
            wait_for(&calls, 1);
            assert!(!lock(&calls.kept).waiting[0].carrier.runs);
            calls.moved(&lives(studio));
            let refused = agent.join().unwrap().unwrap_err().coded.unwrap();
            assert_eq!(refused.code, "plan.refused.farAway");
            assert_eq!(refused.args, json!({ "name": "studio" }));
        });
        assert!(began.elapsed() < PATIENT.answer / 4);
    }

    #[test]
    fn no_request_keeps_an_agent_longer_than_the_time_for_an_answer() {
        let calls = Calls::new(QUICK);
        calls.serves(DESK.0);
        let began = Instant::now();
        // It was given to nobody, so nothing was recorded there.
        assert_eq!(
            code(calls.wait(report("a", "one"), DESK)),
            "plan.refused.farAway"
        );
        let took = began.elapsed();
        assert!(
            took >= QUICK.answer && took < QUICK.answer + SLACK,
            "{took:?}"
        );
        assert!(lock(&calls.kept).waiting.is_empty());
    }

    #[test]
    fn the_clock_of_a_call_stands_during_a_request_and_leaves_time_for_two_rounds() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let ms = Duration::from_millis;
        let new = Clock {
            left: TIMES.carrier,
            runs: true,
            since: start,
        };
        // Requests in service from and to, and what is left right after the last one.
        for (served, left) in [
            (vec![(2000, 10_000)], 3000),
            (vec![(4900, 12_900)], 1000),
            (vec![(4900, 12_900), (13_500, 20_000)], 1000),
            // A window that asks for other things all the time gives the call no more time.
            (vec![(4900, 4910), (4950, 4960)], 60),
        ] {
            let mut clock = new;
            for (from, to) in &served {
                clock.turn(false, TIMES.rounds, at(*from));
                assert_eq!(clock.left(at(*to)), Duration::MAX, "it stands");
                clock.turn(true, TIMES.rounds, at(*to));
            }
            let over = served[served.len() - 1].1;
            assert_eq!(clock.left(at(over)), ms(left), "{served:?}");
            assert_eq!(clock.left(at(over + left)), Duration::ZERO, "{served:?}");
        }
    }

    #[test]
    fn a_call_that_comes_twice_is_carried_once_and_both_hear_the_answer() {
        let calls = Calls::new(TIMES);
        thread::scope(|scope| {
            let first = scope.spawn(|| calls.wait(report("a", "one"), DESK));
            assert_eq!(given(&calls).len(), 1);
            let mut named = report("a", "one");
            named.from.title = "Dates".to_owned();
            let second = scope.spawn(|| calls.wait(named, DESK));
            while lock(&calls.kept).waiting[0].held < 2 {
                thread::sleep(Duration::from_millis(1));
            }
            assert_eq!(calls.give(&lives(DESK), Duration::ZERO), []);
            let other = calls.wait(report("a", "two"), DESK).unwrap_err();
            assert_eq!(
                other.message,
                "The change ID was used with different content."
            );
            calls.answer("a", told("first"));
            calls.answer("a", told("second"));
            for agent in [first, second] {
                assert_eq!(agent.join().unwrap().unwrap(), json!({ "text": "first" }));
            }
        });
        assert!(lock(&calls.kept).waiting.is_empty());
    }

    #[test]
    fn a_call_goes_only_to_who_sees_its_plan_there() {
        let calls = Calls::new(TIMES);
        let studio = ("h-00000000000000bb", "studio");
        thread::scope(|scope| {
            let agent = scope.spawn(|| calls.wait(report("a", "one"), DESK));
            while lock(&calls.kept).waiting.is_empty() {
                thread::sleep(Duration::from_millis(1));
            }
            let mut other = lives(DESK);
            other[0].repo = "f".repeat(40);
            assert_eq!(calls.give(&other, Duration::ZERO), []);
            assert_eq!(calls.give(&lives(studio), Duration::ZERO), []);
            // The person chose the plan of a third computer meanwhile.
            calls.moved(&lives(studio));
            assert_eq!(
                calls.goes_to("a"),
                Some((REPO.to_owned(), studio.0.to_owned()))
            );
            assert_eq!(calls.give(&lives(DESK), Duration::ZERO), []);
            assert_eq!(calls.give(&lives(studio), Duration::ZERO).len(), 1);
            calls.answer("a", Answer::Refused(away("studio")));
            assert_eq!(code(agent.join().unwrap()), "plan.refused.farAway");
        });
    }

    #[test]
    fn what_does_not_fit_into_a_frame_is_not_given_out() {
        let calls = Calls::new(TIMES);
        let heavy = |id: &str, size: usize| Call {
            args: json!({ "text": "x".repeat(size) }),
            ..report(id, "one")
        };
        let refused = calls.wait(heavy("a", LARGEST), DESK);
        assert_eq!(code(refused), "plan.refused.farLarge");
        thread::scope(|scope| {
            for id in ["a", "b", "c"] {
                let calls = &calls;
                let call = heavy(id, LARGEST - 100);
                scope.spawn(move || calls.wait(call, DESK).unwrap());
            }
            while lock(&calls.kept).waiting.len() < 3 {
                thread::sleep(Duration::from_millis(1));
            }
            let first = given(&calls);
            let second = given(&calls);
            assert_eq!((first.len(), second.len()), (2, 1));
            for call in first.iter().chain(&second) {
                calls.answer(&call.id, told("Stored."));
            }
        });
    }
}
