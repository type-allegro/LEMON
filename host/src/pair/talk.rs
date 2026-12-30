//! What two computers say to each other when they pair with a short code (docs/remote.md section 11).
//!
//! | Message | From the one that | Holds                                                                  |
//! | ------- | ----------------- | ---------------------------------------------------------------------- |
//! | 1       | joins             | the proof of the code (`wire::Channel::with_code`)                     |
//! | 2       | offers            | its half of the handshake, or one byte that says why not               |
//! | 3       | joins             | `me`: its name and its key                                             |
//! | 4       | offers            | `here`: its name and its client code                                   |
//! | 5       | joins             | `codes`: its client code, and the host code for the one that offers    |
//! | 6       | offers            | `kept`: the host code for the one that joins; it has written its files |
//!
//! From 3 on either side can say `no` with a reason instead, and the connection ends.
use super::{
    Code, Entry, HostCode, PairError, check_label, client_code,
    code::ShortCode,
    offer::Offer,
    parse,
    room::{self, Other, Room},
};
use crate::wire::{Channel, Role, Turned, allowed};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpStream, time::timeout};

/// How long the connection, and each message after the handshake, may take.
const STEP: Duration = Duration::from_secs(6);

/// Why two computers were not paired. `Here` is the computer whose person reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// No address of this computer is one that another computer reaches.
    NoAddress,
    /// The first and the last port of an offer. Other programs have all of them.
    PortsTaken(u16, u16),
    /// Nothing at this address answers as a LEMON that shows a code.
    Nobody(SocketAddrV4),
    Code,
    Ended,
    Itself,
    /// The connection ended or stopped after the code was proven.
    Cut,
    /// The other LEMON pairs in another way.
    Way,
    /// A limit of section 2, and how many computers it allows.
    FullHere(usize),
    FullThere(usize),
    FilesHere,
    FilesThere,
}

impl From<PairError> for Refusal {
    fn from(error: PairError) -> Self {
        match error {
            PairError::Files(_) => Self::FilesHere,
            PairError::OwnCode => Self::Itself,
            // Every other fault is one of a code that the other LEMON made.
            _ => Self::Way,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Said {
    Me { name: String, key: String },
    Here { name: String, client: String },
    Codes { client: String, host: String },
    Kept { host: String },
    No(No),
}

/// A refusal as the other side hears it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum No {
    Ended,
    Itself,
    Cut,
    Way,
    Full(usize),
    Files,
}

impl No {
    fn of(refusal: &Refusal) -> Self {
        match refusal {
            Refusal::Ended => Self::Ended,
            Refusal::Itself => Self::Itself,
            Refusal::Cut => Self::Cut,
            Refusal::FullHere(most) => Self::Full(*most),
            Refusal::FilesHere => Self::Files,
            _ => Self::Way,
        }
    }

    fn heard(self) -> Refusal {
        match self {
            Self::Ended => Refusal::Ended,
            Self::Itself => Refusal::Itself,
            Self::Cut => Refusal::Cut,
            Self::Way => Refusal::Way,
            Self::Full(most) => Refusal::FullThere(most),
            Self::Files => Refusal::FilesThere,
        }
    }
}

type Line = Channel<TcpStream>;

async fn say(line: &mut Line, said: &Said) -> Result<(), Refusal> {
    let bytes = serde_json::to_vec(said).map_err(|_| Refusal::Way)?;
    match timeout(STEP, line.write(&bytes)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(Refusal::Cut),
    }
}

async fn hear(line: &mut Line) -> Result<Said, Refusal> {
    let Ok(Ok(bytes)) = timeout(STEP, line.read()).await else {
        return Err(Refusal::Cut);
    };
    match serde_json::from_slice(&bytes) {
        Ok(Said::No(no)) => Err(no.heard()),
        Ok(said) => Ok(said),
        Err(_) => Err(Refusal::Way),
    }
}

/// This computer: its data folder, its public key, and the first port at which it awaits the hosts of
/// others (`room::Room::port`).
#[derive(Clone)]
pub struct Here {
    pub root: PathBuf,
    pub key: [u8; 32],
    pub port: u16,
}

/// The address this computer has on a connection.
pub fn own_address(stream: &TcpStream) -> Option<Ipv4Addr> {
    match stream.local_addr().map(|address| address.ip()) {
        Ok(IpAddr::V4(ip)) if allowed(ip) => Some(ip),
        _ => None,
    }
}

/// What this side gave the other one of itself: where it awaits the host of the other.
struct Given {
    address: Ipv4Addr,
    port: u16,
}

impl Given {
    fn code(&self, here: &Here) -> Result<String, Refusal> {
        Ok(client_code(self.address, self.port, &here.key)?)
    }

    /// The other computer as its two codes and its name say it is. Everything in them has to fit what
    /// was said before.
    fn read(&self, here: &Here, name: &str, client: &str, host: &str) -> Result<Other, Refusal> {
        let name = check_label(name)?;
        let Code::Client(client) = parse(client, &here.key, Some(Role::Client))? else {
            return Err(Refusal::Way);
        };
        let Code::Host(host) = parse(host, &here.key, Some(Role::Host))? else {
            return Err(Refusal::Way);
        };
        let fits = (host.key, host.host, host.client, host.port)
            == (client.key, client.address, self.address, self.port);
        fits.then_some(Other { name, client, host })
            .ok_or(Refusal::Way)
    }
}

/// What `pair.join` asks for.
pub struct Join {
    /// How this computer is called on the other one.
    pub name: String,
    pub address: SocketAddrV4,
    pub code: ShortCode,
    pub replace: Option<String>,
}

/// Pairs with the computer that shows this code at this address. It writes files, so it runs where
/// blocking is allowed.
pub async fn join(here: &Here, asked: &Join) -> Result<Entry, Refusal> {
    let nobody = || Refusal::Nobody(asked.address);
    let Ok(Ok(stream)) = timeout(STEP, TcpStream::connect(asked.address)).await else {
        return Err(nobody());
    };
    stream.set_nodelay(true).map_err(|_| nobody())?;
    let address = own_address(&stream).ok_or(Refusal::NoAddress)?;
    let mut line = match Channel::with_code(stream, &asked.code.key()).await {
        Ok(line) => line,
        // Until its answer is here, nothing says that a LEMON is there.
        Err(None) => return Err(nobody()),
        Err(Some(Turned::Code)) => return Err(Refusal::Code),
        Err(Some(Turned::Ended)) => return Err(Refusal::Ended),
        Err(Some(Turned::Way)) => return Err(Refusal::Way),
    };
    let joined = join_over(&mut line, here, asked, address).await;
    if let Err(refusal) = &joined {
        let _ = say(&mut line, &Said::No(No::of(refusal))).await;
    }
    joined
}

async fn join_over(
    line: &mut Line,
    here: &Here,
    asked: &Join,
    address: Ipv4Addr,
) -> Result<Entry, Refusal> {
    let me = Said::Me {
        name: asked.name.clone(),
        key: hex::encode(here.key),
    };
    say(line, &me).await?;
    let Said::Here { name, client } = hear(line).await? else {
        return Err(Refusal::Way);
    };
    let Code::Client(there) = parse(&client, &here.key, Some(Role::Client))? else {
        return Err(Refusal::Way);
    };
    let replace = asked.replace.as_deref();
    let given = Given {
        address,
        port: Room::beside(&here.root, &there.key, replace)?.port(here.port),
    };
    let host = HostCode::new(address, there.address, there.port, here.key, &there.key);
    let codes = Said::Codes {
        client: given.code(here)?,
        host: host.encode(),
    };
    say(line, &codes).await?;
    let Said::Kept { host } = hear(line).await? else {
        return Err(Refusal::Way);
    };
    let other = given.read(here, &name, &client, &host)?;
    room::keep(&here.root, &other, replace)
}

/// The side that offers, once the other one has proven the code. The offer ends when the two files of the
/// other computer are written.
pub(super) async fn answer(mut line: Line, address: Ipv4Addr, offer: Arc<Offer>) {
    let answered = answer_over(&mut line, address, &offer).await;
    let last = match answered {
        Ok(host) => Said::Kept { host },
        Err(refusal) => Said::No(No::of(&refusal)),
    };
    let _ = say(&mut line, &last).await;
}

async fn answer_over(
    line: &mut Line,
    address: Ipv4Addr,
    offer: &Arc<Offer>,
) -> Result<String, Refusal> {
    let here = &offer.here;
    let Said::Me { name, key } = hear(line).await? else {
        return Err(Refusal::Way);
    };
    let key: [u8; 32] = (hex::decode(key).ok())
        .and_then(|key| key.try_into().ok())
        .ok_or(Refusal::Way)?;
    if key == here.key {
        return Err(Refusal::Itself);
    }
    let (own_name, port) = {
        let offer = Arc::clone(offer);
        blocking(move || offer.room_for(&key)).await?
    };
    let given = Given { address, port };
    let me = Said::Here {
        name: own_name,
        client: given.code(here)?,
    };
    say(line, &me).await?;
    let Said::Codes { client, host } = hear(line).await? else {
        return Err(Refusal::Way);
    };
    let other = given.read(here, &name, &client, &host)?;
    if other.client.key != key {
        return Err(Refusal::Way);
    }
    let there = &other.client;
    let host = HostCode::new(address, there.address, there.port, here.key, &key).encode();
    let offer = Arc::clone(offer);
    blocking(move || offer.use_up(&other)).await?;
    Ok(host)
}

/// Runs what reads and writes files beside the tasks of the host.
async fn blocking<R: Send + 'static>(
    work: impl FnOnce() -> Result<R, Refusal> + Send + 'static,
) -> Result<R, Refusal> {
    let done = tokio::task::spawn_blocking(work).await;
    done.unwrap_or(Err(Refusal::FilesHere))
}

/// The address of a connection to an offer, when it comes from where another computer of the person can be.
pub(super) fn is_near(from: SocketAddr) -> bool {
    matches!(from.ip(), IpAddr::V4(ip) if allowed(ip))
}
