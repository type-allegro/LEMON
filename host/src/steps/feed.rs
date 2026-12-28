//! Keeping the rules of section 9.4 incremental (docs/extension.md section 9.4: rules run after
//! each stored event). The `rules::State` of each episode that got events lately stays in memory
//! between transactions, with the newest event it read, so one `catch_up` feeds the rules the
//! events stored or changed since and nothing older: a transaction costs its own events, however
//! long the episode is.
//!
//! The memory is only a shortcut. It belongs to one journal (a random token in `meta`) and to
//! the `steps_mark` its last `catch_up` wrote: when the mark is another (a rolled back
//! transaction, another process, a restart), or an episode is not in it, the episode's state is
//! built again from all its events, and what is stored already is not stored twice. An event the
//! rules read that changes later in a way the rules see (`rules::reads`: a call declined after
//! it was reported, a check whose outcome another channel corrects) builds the episode's state
//! again as well; a change they do not see (an output, a version) costs nothing. So does a
//! change the command scan stored (section 4.8) whose place, its command's (`rules::Ev::place`),
//! comes before an event the rules read already: the rules read it before that event.
//!
//! The fact of a check whose result nobody told has a slot (`rules::told_slot`): when a channel
//! tells the result later, the state is built again and the fact of the same event is stored in
//! the place of the one that did not know it.
use super::{
    Draft,
    rules::{self, Ev, Frame, Info, State},
    store,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    collections::{HashMap, HashSet},
    hash::{BuildHasher, DefaultHasher, Hash, Hasher},
    sync::{Mutex, PoisonError},
};

/// How many episodes of one journal are kept, and how many journals.
const EPISODES: usize = 64;
const JOURNALS: usize = 8;
/// The `meta` key of the journal's token.
const TOKEN: &str = "steps_token";

/// What the rules keep of one episode.
struct Live {
    session: i64,
    workspace: String,
    state: State,
    /// Every event up to this ID was fed or passed over; the events after it that were not fed
    /// wait for a command's end.
    upto: i64,
    /// The order key (`Ev::key`) of the last event fed.
    last: (i64, i64),
    /// What the rules read of each event fed (`rules::reads`, hashed), by event ID.
    fed: Vec<(i64, u64)>,
    first_prompt: Option<i64>,
    /// The stored step of each slot: its ID, text and events.
    slots: HashMap<String, (i64, String, String)>,
    /// The episode's `unverified` step is stored (or was found stored).
    unverified: bool,
    used: u64,
}

/// The episodes of one journal.
#[derive(Default)]
pub(super) struct Cache {
    token: i64,
    mark: i64,
    episodes: HashMap<i64, Live>,
    clock: u64,
}

static CACHE: Mutex<Vec<Cache>> = Mutex::new(Vec::new());

/// The journal's token: the key of what is kept of it. `catch_up` writes a new one each time it
/// keeps something, so a copy of the journal or a transaction that was rolled back never finds
/// state that is not its own.
fn token(c: &Connection) -> Result<Option<i64>> {
    Ok(c.prepare_cached("SELECT value FROM meta WHERE key=?1")?
        .query_row([TOKEN], |r| r.get(0))
        .optional()?)
}

/// Takes the episodes kept for this journal out of the shared memory, or none when `mark` is not
/// the mark they were kept at.
pub(super) fn take(c: &Connection, mark: i64) -> Result<Cache> {
    let token = token(c)?;
    let mut all = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    let found = token
        .and_then(|token| all.iter().position(|k| k.token == token))
        .map(|i| all.remove(i));
    Ok(match found {
        Some(kept) if kept.mark == mark => kept,
        _ => Cache::default(),
    })
}

/// Puts the episodes back, kept at `mark` (the `steps_mark` the transaction writes) under a new
/// token.
pub(super) fn give_back(c: &Connection, mut cache: Cache, mark: i64) -> Result<()> {
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    std::time::SystemTime::now().hash(&mut hasher);
    mark.hash(&mut hasher);
    let token = i64::try_from(hasher.finish() >> 1).unwrap_or(0);
    c.prepare_cached(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )?
    .execute(params![TOKEN, token])?;
    let old = cache.token;
    cache.token = token;
    cache.mark = mark;
    while cache.episodes.len() > EPISODES {
        let Some(oldest) = cache
            .episodes
            .iter()
            .min_by_key(|(_, live)| live.used)
            .map(|(id, _)| *id)
        else {
            break;
        };
        cache.episodes.remove(&oldest);
    }
    let mut all = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    all.retain(|k| k.token != old && k.token != token);
    all.push(cache);
    while all.len() > JOURNALS {
        all.remove(0);
    }
    Ok(())
}

/// Forgets what is kept of an episode of this journal.
pub(super) fn forget(c: &Connection, episode: i64) -> Result<()> {
    if let Some(token) = token(c)? {
        let mut all = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
        for kept in all.iter_mut().filter(|k| k.token == token) {
            kept.episodes.remove(&episode);
        }
    }
    Ok(())
}

fn hash(e: &Ev) -> u64 {
    let mut hasher = DefaultHasher::new();
    rules::reads(e).to_string().hash(&mut hasher);
    hasher.finish()
}

/// A stored step as `put` and the rules tell it from another.
type Key = (String, String, String, String, String);

fn key(draft: &Draft) -> Key {
    (
        draft.source.clone(),
        draft.kind.to_owned(),
        draft.text.clone(),
        store::items_text(&draft.items),
        store::events_text(&draft.events),
    )
}

impl Live {
    fn new(info: &Info) -> Live {
        Live {
            session: info.session,
            workspace: info.workspace.clone(),
            state: State::default(),
            upto: 0,
            last: (0, 0),
            fed: Vec::new(),
            first_prompt: None,
            slots: HashMap::new(),
            unverified: false,
            used: 0,
        }
    }

    /// Feeds `events` (none of them fed yet, none before `last`) in the order of `Ev::key` until
    /// a command that waits for its end, which an episode that has ended passes over.
    fn feed(
        &mut self,
        c: &Connection,
        mut events: Vec<Ev>,
        frame: &mut Frame,
        out: &mut Vec<Draft>,
    ) -> Result<()> {
        events.sort_by_key(Ev::key);
        for e in events {
            if e.pending {
                if frame.closed {
                    self.state.pass_over(&e);
                    continue;
                }
                // It and the events after it are read next time, a change fed before it in the
                // place of an older command excepted.
                self.upto = self.upto.min(e.id - 1);
                break;
            }
            if e.kind == "prompt" && self.first_prompt.is_none() {
                self.first_prompt = rules::first_prompt(c, &self.workspace, self.session)?;
            }
            frame.first_prompt = self.first_prompt;
            self.state.feed(&e, frame, out);
            let at = self.fed.partition_point(|(id, _)| *id < e.id);
            self.fed.insert(at, (e.id, hash(&e)));
            self.last = e.key();
            self.upto = self.upto.max(e.id);
        }
        Ok(())
    }

    /// Feeds the events stored or changed since the last call. `false` when an event the rules
    /// read before changed in a way they see, or a new one comes before the last event fed: the
    /// state must be built again.
    fn advance(
        &mut self,
        c: &Connection,
        episode: i64,
        frame: &mut Frame,
        out: &mut Vec<Draft>,
    ) -> Result<bool> {
        let mut new = Vec::new();
        for e in rules::events_since(c, self.session, episode, self.upto)? {
            match self.fed.binary_search_by_key(&e.id, |(id, _)| *id) {
                Ok(i) if self.fed[i].1 == hash(&e) => {}
                Ok(_) => return Ok(false),
                // A change the command scan stored in the place of a command read already.
                Err(_) if e.id > self.upto && e.key() < self.last => return Ok(false),
                Err(_) if e.id > self.upto => new.push(e),
                // A command passed over while it waited is still waiting.
                Err(_) if e.pending => {}
                Err(_) => return Ok(false),
            }
        }
        self.feed(c, new, frame, out)?;
        Ok(true)
    }

    /// Stores a step of a slot, or changes it in place. Returns whether the table changed.
    fn put_slot(&mut self, c: &Connection, ctx: &store::Ctx, draft: &Draft) -> Result<bool> {
        let Some(slot) = draft.slot.clone() else {
            return Ok(false);
        };
        let events = store::events_text(&draft.events);
        let id = match self.slots.get(&slot) {
            Some((_, text, stored)) if *text == draft.text && *stored == events => {
                return Ok(false);
            }
            Some((id, _, _)) => {
                store::update(c, *id, draft)?;
                *id
            }
            None => store::insert(c, ctx, draft)?,
        };
        store::own(c, id, &draft.owns)?;
        self.slots.insert(slot, (id, draft.text.clone(), events));
        Ok(true)
    }

    /// Stores the steps of events fed for the first time: each is new.
    fn store_new(&mut self, c: &Connection, ctx: &store::Ctx, drafts: &[Draft]) -> Result<usize> {
        let mut changed = 0;
        for draft in drafts {
            if draft.slot.is_some() {
                changed += usize::from(self.put_slot(c, ctx, draft)?);
            } else {
                let id = store::insert(c, ctx, draft)?;
                store::own(c, id, &draft.owns)?;
                changed += 1;
            }
        }
        Ok(changed)
    }

    /// Stores the steps of a state built again: the ones that are stored already are skipped and
    /// slots are found among the stored steps.
    fn store_again(
        &mut self,
        c: &Connection,
        ctx: &store::Ctx,
        mut drafts: Vec<Draft>,
    ) -> Result<usize> {
        rules::newest_per_slot(&mut drafts);
        let mut seen: HashSet<Key> = HashSet::new();
        for stored in store::stored_of(c, self.session, ctx.episode)? {
            if let Some(slot) = &stored.slot {
                self.slots.insert(
                    slot.clone(),
                    (stored.id, stored.text.clone(), stored.events.clone()),
                );
            }
            seen.insert((
                stored.source,
                stored.kind,
                stored.text,
                stored.items,
                stored.events,
            ));
        }
        for draft in &mut drafts {
            if draft.kind == "verify"
                && draft.slot.is_none()
                && let [event] = draft.events[..]
            {
                draft.slot = Some(rules::told_slot(event)).filter(|s| self.slots.contains_key(s));
            }
        }
        let mut changed = 0;
        for draft in &drafts {
            if draft.slot.is_some() {
                changed += usize::from(self.put_slot(c, ctx, draft)?);
            } else if seen.insert(key(draft)) {
                let id = store::insert(c, ctx, draft)?;
                store::own(c, id, &draft.owns)?;
                changed += 1;
            }
        }
        Ok(changed)
    }

    /// Stores `unverified` once the episode has ended, once per episode: the step lists no edit
    /// (section 6.9), so one ended episode has one such line. A step of the rule stored already,
    /// by this host or by an earlier one that listed the edit with it, is kept as it is.
    fn end(&mut self, c: &Connection, ctx: &store::Ctx, frame: &mut Frame) -> Result<usize> {
        if self.unverified || frame.goes_on {
            return Ok(0);
        }
        if let Some(episode) = ctx
            .episode
            .filter(|_| frame.closed && self.state.asks_before())
        {
            frame.before = rules::before(c, self.session, episode)?;
        }
        let Some(draft) = self.state.unverified(frame) else {
            return Ok(0);
        };
        self.unverified = true;
        if store::has_rule_step(c, ctx, &draft.source)? {
            return Ok(0);
        }
        Ok(usize::from(store::put(c, ctx, &draft)?.changed()))
    }
}

impl Cache {
    /// Feeds the rules of `episode` what is new and stores the steps it gives. Returns how many
    /// steps were stored or changed.
    pub(super) fn run(&mut self, c: &Connection, episode: i64) -> Result<usize> {
        self.clock += 1;
        let Some(info) = rules::load(c, episode)? else {
            self.episodes.remove(&episode);
            return Ok(0);
        };
        if matches!(info.actor.as_str(), "person" | "git") {
            return Ok(0);
        }
        let mut frame = rules::frame(c, &info, episode)?;
        let ctx = store::Ctx {
            workspace: info.workspace.clone(),
            session: info.session,
            episode: Some(episode),
        };
        let mut drafts = Vec::new();
        let kept = match self.episodes.get_mut(&episode) {
            Some(live) => live.advance(c, episode, &mut frame, &mut drafts)?,
            None => false,
        };
        let stored = if kept {
            let live = self.episodes.get_mut(&episode).expect("kept above");
            live.store_new(c, &ctx, &drafts)?
        } else {
            drafts.clear();
            let mut live = Live::new(&info);
            let events = rules::load_events(c, info.session, episode)?;
            live.feed(c, events, &mut frame, &mut drafts)?;
            let stored = live.store_again(c, &ctx, drafts)?;
            self.episodes.insert(episode, live);
            stored
        };
        let live = self.episodes.get_mut(&episode).expect("stored above");
        live.used = self.clock;
        Ok(stored + live.end(c, &ctx, &mut frame)?)
    }
}

/// `rules::run`: the steps of an episode from all its events again, stored where they are not
/// yet; what was kept of the episode is forgotten.
pub(super) fn rerun(c: &Connection, episode: i64) -> Result<usize> {
    forget(c, episode)?;
    Cache::default().run(c, episode)
}
