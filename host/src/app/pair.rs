//! Pairing with another computer from the window (docs/remote.md section 11), and whether this one stays
//! reachable without a window. What is said, listened to and written is in `crate::pair`.
use super::{App, answered, once, store};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    coded,
    journal::{Shared, internal},
    pair::{
        self, Entry, PairError,
        code::ShortCode,
        offer::{self, Offers, Shown},
        room,
        talk::{self, Here, Refusal},
    },
    rpc::call,
    wire::{Identity, allowed},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    sync::{Mutex, PoisonError},
};

/// The setting of `pair.reachable`.
const REACHABLE: &str = "reachable";
/// The addresses one request can name.
const ADDRESSES: usize = 64;

/// What the host keeps in memory of a pairing.
#[derive(Default)]
pub struct Pairing {
    offers: Offers,
    /// Held while this computer joins another one: the same press asked again waits for the first one.
    joining: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Offer {
    name: String,
    addresses: Vec<String>,
    replace: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Join {
    name: String,
    address: String,
    code: String,
    replace: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Remove {
    #[serde(rename = "ref")]
    reference: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reachable {
    on: bool,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Nothing {}

/// `Paired` of `shared/app.ts`.
#[derive(Serialize)]
struct Paired {
    #[serde(rename = "ref")]
    reference: String,
    name: String,
    address: Ipv4Addr,
}

impl From<Entry> for Paired {
    fn from(entry: Entry) -> Self {
        Self {
            reference: entry.reference,
            name: entry.link.name,
            address: entry.link.host,
        }
    }
}

#[derive(Serialize)]
struct List {
    computers: Vec<Paired>,
    offer: Option<Shown>,
    reachable: bool,
}

/// Runs a `pair.*` method.
pub fn call_method(
    app: &App,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    let root = journal.root();
    match method {
        "pair.offer" => call(params, |p: Offer| {
            let ask = offer::Ask {
                name: own_name(&p.name)?,
                addresses: addresses(&p.addresses)?,
                replace: replaced(p.replace)?,
            };
            let _runtime = runtime()?.enter();
            let ports = offer::ports();
            (app.pairing.offers.open(here(journal)?, ask, ports.offer)).map_err(refused)
        }),
        "pair.cancel" => call(params, |_: Nothing| {
            app.pairing.offers.cancel();
            Ok(json!({}))
        }),
        "pair.join" => call(params, |p: Join| {
            let asked = talk::Join {
                name: own_name(&p.name)?,
                address: address(&p.address)?,
                code: ShortCode::read(&p.code).ok_or_else(no_code)?,
                replace: replaced(p.replace)?,
            };
            let known = || journal.with(|j| answered(j, method, &p.change, params));
            if let Some(answer) = known()? {
                return Ok(answer);
            }
            let joining = &app.pairing.joining;
            let _alone = joining.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(answer) = known()? {
                return Ok(answer);
            }
            let joined = runtime()?.block_on(talk::join(&here(journal)?, &asked));
            let paired = Paired::from(joined.map_err(refused)?);
            let answer = serde_json::to_value(paired).map_err(internal)?;
            Ok(stored(journal, method, &p.change, params, now, answer))
        }),
        "pair.list" => call(params, |_: Nothing| {
            let listing = pair::list(root).map_err(|error| refused(error.into()))?;
            Ok(List {
                computers: listing.hosts.into_iter().map(Paired::from).collect(),
                offer: app.pairing.offers.shown(),
                reachable: is_reachable(journal),
            })
        }),
        "pair.remove" => call(params, |p: Remove| {
            check_ref(&p.reference)?;
            if let Some(answer) = journal.with(|j| answered(j, method, &p.change, params))? {
                return Ok(answer);
            }
            room::forget(root, &p.reference).map_err(|error| refused(error.into()))?;
            Ok(stored(journal, method, &p.change, params, now, json!({})))
        }),
        "pair.reachable" => call(params, |p: Reachable| {
            once(journal, method, &p.change, params, now, |j| {
                j.transact(|c| store::set_setting(c, REACHABLE, &p.on))
                    .map_err(internal)?;
                Ok(json!({ "on": p.on }))
            })
        }),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}

/// Whether the person wants this computer to be reachable without a window. It asks for no turn at the
/// journal: `Host::unattended` asks several times a second.
pub(crate) fn is_reachable(journal: &Shared) -> bool {
    let read = journal.look(|j| store::setting(j.db(), REACHABLE));
    matches!(read, Some(Ok(Some(true))))
}

/// Keeps the answer of what is done already. It is given also when it cannot be kept.
fn stored(
    journal: &Shared,
    method: &str,
    change: &str,
    params: &Value,
    now: i64,
    answer: Value,
) -> Value {
    let kept = once(journal, method, change, params, now, |_| Ok(answer.clone()));
    if let Err(error) = kept {
        eprintln!(
            "LEMON host: the answer of {method} is not stored: {}",
            error.message
        );
    }
    answer
}

fn runtime() -> ApiResult<tokio::runtime::Handle> {
    tokio::runtime::Handle::try_current().map_err(internal)
}

fn here(journal: &Shared) -> ApiResult<Here> {
    let identity = Identity::made(journal.root()).map_err(internal)?;
    Ok(Here {
        root: journal.root().to_owned(),
        key: identity.public,
        port: offer::ports().link,
    })
}

/// How this computer is called on the other one: the name the system has for it.
fn own_name(name: &str) -> ApiResult<String> {
    pair::check_label(name).map_err(|_: PairError| {
        refuse(
            ErrorKind::Invalid,
            coded!(
                "pair.refused.name",
                json!({}),
                "LEMON cannot use the name of this computer. Give it another one of 1 to 64 bytes in the \
                 settings of the system, then try again."
            ),
        )
    })
}

fn addresses(told: &[String]) -> ApiResult<Vec<Ipv4Addr>> {
    if told.len() > ADDRESSES {
        return Err(fail(ErrorKind::Invalid, "Give at most 64 addresses."));
    }
    (told.iter())
        .map(|text| text.parse())
        .collect::<Result<_, _>>()
        .map_err(|_| {
            fail(
                ErrorKind::Invalid,
                "Give IPv4 addresses without a port, such as 100.64.1.7.",
            )
        })
}

/// The address a person typed, with the port of an offer when it names none.
fn address(text: &str) -> ApiResult<SocketAddrV4> {
    let text = text.trim();
    let whole = text.parse::<SocketAddrV4>().ok();
    whole
        .or_else(|| Some(SocketAddrV4::new(text.parse().ok()?, offer::ports().offer)))
        .filter(|address| allowed(*address.ip()) && address.port() >= 1024)
        .ok_or_else(|| {
            refuse(
                ErrorKind::Invalid,
                coded!(
                    "pair.refused.address",
                    json!({}),
                    "LEMON does not use this address. Type the one that the other computer shows, such \
                     as 100.64.1.7:47110."
                ),
            )
        })
}

fn check_ref(reference: &str) -> ApiResult<()> {
    if room::is_computer(reference) {
        return Ok(());
    }
    Err(fail(
        ErrorKind::Invalid,
        "Give the ref of a paired computer, as pair.list names it.",
    ))
}

fn replaced(replace: Option<String>) -> ApiResult<Option<String>> {
    replace.as_deref().map_or(Ok(()), check_ref)?;
    Ok(replace)
}

fn no_code() -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "pair.refused.noCode",
            json!({}),
            "A code is eight letters and digits, without 0, 1, I and O. Type the one that the other \
             computer shows."
        ),
    )
}

/// The sentence of a refusal, which says what the person does next.
fn refused(refusal: Refusal) -> ApiError {
    let (kind, said) = match refusal {
        Refusal::NoAddress => (
            ErrorKind::Unsupported,
            coded!(
                "pair.refused.noAddress",
                json!({}),
                "Another computer cannot reach any address of this one. Connect both to the same network \
                 or tailnet, then try again."
            ),
        ),
        Refusal::PortsTaken(first, last) => (
            ErrorKind::Conflict,
            coded!(
                "pair.refused.portsTaken",
                json!({ "first": first, "last": last }),
                format!(
                    "Other programs use the ports {first} to {last} of this computer. Close one of \
                     them, then try again."
                )
            ),
        ),
        Refusal::Nobody(address) => (
            ErrorKind::NotFound,
            coded!(
                "pair.refused.nobody",
                json!({ "address": address.to_string() }),
                format!(
                    "No LEMON shows a code at {address}. Check the address, and whether the other \
                     computer still shows its code."
                )
            ),
        ),
        Refusal::Code => (
            ErrorKind::Invalid,
            coded!(
                "pair.refused.code",
                json!({}),
                "The other computer shows another code. Check it and type it again. The third wrong \
                 code ends it."
            ),
        ),
        Refusal::Ended => (
            ErrorKind::Stale,
            coded!(
                "pair.refused.ended",
                json!({}),
                "The code of the other computer has ended. Show a new one there and type it here."
            ),
        ),
        Refusal::Itself => (
            ErrorKind::Invalid,
            coded!(
                "pair.refused.itself",
                json!({}),
                "This is the code of this computer. Type it on the other computer."
            ),
        ),
        Refusal::Cut => (
            ErrorKind::Stale,
            coded!(
                "pair.refused.cut",
                json!({}),
                "The connection ended before the two computers were paired. Try again with the code \
                 that the other computer shows now."
            ),
        ),
        Refusal::Way => (
            ErrorKind::Unsupported,
            coded!(
                "pair.refused.way",
                json!({}),
                "LEMON on the other computer is another version and pairs in another way. Update LEMON \
                 on both computers, then try again."
            ),
        ),
        Refusal::FullHere(most) => (
            ErrorKind::Conflict,
            coded!(
                "pair.refused.fullHere",
                json!({ "most": most }),
                format!(
                    "This computer is paired with {most} computers already, which is the most. Remove \
                     one of them here, then try again."
                )
            ),
        ),
        Refusal::FullThere(most) => (
            ErrorKind::Conflict,
            coded!(
                "pair.refused.fullThere",
                json!({ "most": most }),
                format!(
                    "The other computer is paired with {most} computers already, which is the most. \
                     Remove one of them there, then try again."
                )
            ),
        ),
        Refusal::FilesHere => (
            ErrorKind::Internal,
            coded!(
                "pair.refused.filesHere",
                json!({}),
                "LEMON could not read or write the paired computers in its data folder. Check the free \
                 space and the permissions of the folder, then try again."
            ),
        ),
        Refusal::FilesThere => (
            ErrorKind::Internal,
            coded!(
                "pair.refused.filesThere",
                json!({}),
                "LEMON on the other computer could not write in its data folder. Check the free space \
                 and the permissions of the folder there, then try again."
            ),
        ),
    };
    refuse(kind, said)
}
