//! The offer to pair (docs/remote.md section 11): this computer shows a code, listens for ten minutes and
//! is paired with the first computer that proves the code. It lives in the host's memory alone.
use super::{
    DEFAULT_PORT, Entry,
    code::ShortCode,
    room::{self, Other, PORTS, Room},
    talk::{self, Here, Refusal},
};
use crate::{
    transcript::now_ms,
    wire::{Knock, Proven, Turned, allowed},
};
use serde::Serialize;
use std::{
    net::{Ipv4Addr, SocketAddrV4, TcpListener as StdListener},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{Semaphore, watch},
    time::sleep,
};

/// The first port of an offer. What a person types without a port means this one.
pub const OFFER_PORT: u16 = 47110;
const LASTS: Duration = Duration::from_secs(600);
/// This many wrong codes end an offer.
const WRONG: u32 = 3;
/// Connections an offer serves at once. One that says nothing is gone after the 6 s of a handshake.
const AT_ONCE: usize = 16;

/// The first ports of the two ranges, each of `room::PORTS` ports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ports {
    pub offer: u16,
    /// Where this computer awaits the host of a paired one.
    pub link: u16,
}

/// A seam for tests, used only while external agents are off (`LEMON_EXTERNAL_PROVIDERS=off`): a LEMON
/// of the same computer can use the ports, and nobody waits ten minutes.
fn told(name: &str) -> Option<String> {
    let off = std::env::var_os("LEMON_EXTERNAL_PROVIDERS").is_some_and(|v| v == "off");
    std::env::var(name).ok().filter(|_| off)
}

/// `LEMON_TEST_PAIR_PORTS=<offer>-<link>` replaces 47110 and 47100.
pub fn ports() -> Ports {
    let read = |text: String| {
        let (offer, link) = text.split_once('-')?;
        Some(Ports {
            offer: offer.parse().ok()?,
            link: link.parse().ok()?,
        })
    };
    let usual = Ports {
        offer: OFFER_PORT,
        link: DEFAULT_PORT,
    };
    told("LEMON_TEST_PAIR_PORTS")
        .and_then(read)
        .unwrap_or(usual)
}

fn lasts() -> Duration {
    let told = told("LEMON_TEST_PAIR_OFFER_MS").and_then(|ms| ms.parse().ok());
    told.map_or(LASTS, Duration::from_millis)
}

/// `PairOffer` of `shared/app.ts`.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct Shown {
    pub addresses: Vec<String>,
    pub code: String,
    pub until: i64,
}

/// What `pair.offer` asks for.
pub struct Ask {
    /// How this computer is called on the other one.
    pub name: String,
    pub addresses: Vec<Ipv4Addr>,
    pub replace: Option<String>,
}

struct State {
    name: String,
    replace: Option<String>,
    wrong: u32,
    over: bool,
}

pub struct Offer {
    pub(super) here: Here,
    code: ShortCode,
    key: [u8; 32],
    addresses: Vec<SocketAddrV4>,
    until: i64,
    state: Mutex<State>,
    /// True once the offer is over: whoever listens for it stops.
    over: watch::Sender<bool>,
}

impl Offer {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The clock of the computer counts too: it goes on while the computer sleeps.
    fn is_over(&self, state: &State) -> bool {
        state.over || now_ms() >= self.until
    }

    fn end(&self, state: &mut State) {
        state.over = true;
        self.over.send_replace(true);
    }

    fn shown(&self) -> Shown {
        Shown {
            addresses: self.addresses.iter().map(ToString::to_string).collect(),
            code: self.code.text(),
            until: self.until,
        }
    }

    /// Tries the code of the other side and counts it when it is wrong, one at a time: however many
    /// connections come at once, three wrong ones are the most that are tried.
    fn judge<T>(&self, knock: &Knock<T>) -> Result<Proven, Turned>
    where
        T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    {
        if !knock.is_known_way() {
            return Err(Turned::Way);
        }
        let mut state = self.state();
        if self.is_over(&state) {
            return Err(Turned::Ended);
        }
        if let Some(proven) = knock.proves(&self.key) {
            return Ok(proven);
        }
        state.wrong += 1;
        if state.wrong < WRONG {
            return Err(Turned::Code);
        }
        self.end(&mut state);
        Err(Turned::Ended)
    }

    /// The name of this computer, and the port at which it will await the one with this key.
    pub(super) fn room_for(&self, key: &[u8; 32]) -> Result<(String, u16), Refusal> {
        let state = self.state();
        let room = Room::beside(&self.here.root, key, state.replace.as_deref())?;
        Ok((state.name.clone(), room.port(self.here.port)))
    }

    /// Writes the other computer's files and ends the offer, in one step: a second computer, and
    /// `pair.cancel`, come before it or after it.
    pub(super) fn use_up(&self, other: &Other) -> Result<Entry, Refusal> {
        let mut state = self.state();
        if self.is_over(&state) {
            return Err(Refusal::Ended);
        }
        let entry = room::keep(&self.here.root, other, state.replace.as_deref())?;
        self.end(&mut state);
        Ok(entry)
    }
}

/// The offer of a host. There is one at most.
#[derive(Default)]
pub struct Offers {
    open: Mutex<Option<Arc<Offer>>>,
}

impl Offers {
    fn slot(&self) -> MutexGuard<'_, Option<Arc<Offer>>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn shown(&self) -> Option<Shown> {
        let slot = self.slot();
        let offer = slot.as_ref()?;
        let is_over = offer.is_over(&offer.state());
        (!is_over).then(|| offer.shown())
    }

    /// Opens an offer, or answers the one that is open. What the person wants now counts for that one too:
    /// the name, and which computer the new one replaces. Call it inside a Tokio runtime.
    pub fn open(&self, here: Here, ask: Ask, first: u16) -> Result<Shown, Refusal> {
        let mut slot = self.slot();
        if let Some(offer) = &*slot {
            let mut state = offer.state();
            if !offer.is_over(&state) {
                (state.name, state.replace) = (ask.name, ask.replace);
                return Ok(offer.shown());
            }
        }
        let bound = bind(&ask.addresses, first)?;
        let listeners: Vec<TcpListener> = (bound.into_iter())
            .filter_map(|listener| {
                listener.set_nonblocking(true).ok()?;
                TcpListener::from_std(listener).ok()
            })
            .collect();
        let addresses: Vec<SocketAddrV4> = (listeners.iter())
            .filter_map(|listener| match listener.local_addr() {
                Ok(std::net::SocketAddr::V4(address)) => Some(address),
                _ => None,
            })
            .collect();
        let (lasts, code) = (lasts(), ShortCode::random());
        let offer = Arc::new(Offer {
            here,
            key: code.key(),
            code,
            addresses,
            until: now_ms() + i64::try_from(lasts.as_millis()).unwrap_or(i64::MAX),
            state: Mutex::new(State {
                name: ask.name,
                replace: ask.replace,
                wrong: 0,
                over: false,
            }),
            over: watch::Sender::new(false),
        });
        let room = Arc::new(Semaphore::new(AT_ONCE));
        for listener in listeners {
            tokio::spawn(listen(Arc::clone(&offer), listener, Arc::clone(&room)));
        }
        tokio::spawn(end_after(Arc::clone(&offer), lasts));
        let shown = offer.shown();
        *slot = Some(offer);
        Ok(shown)
    }

    pub fn cancel(&self) {
        if let Some(offer) = self.slot().take() {
            offer.end(&mut offer.state());
        }
    }
}

/// Listens at these addresses, all on one port: the first of the range that is free at each of them, else
/// the one that is free at most of them.
fn bind(addresses: &[Ipv4Addr], first: u16) -> Result<Vec<StdListener>, Refusal> {
    let listen = |ip: &Ipv4Addr, port| StdListener::bind(SocketAddrV4::new(*ip, port)).ok();
    let mut here: Vec<Ipv4Addr> = Vec::new();
    for ip in addresses {
        // Any port will do to see that the address is one of this computer.
        if allowed(*ip) && !here.contains(ip) && listen(ip, 0).is_some() {
            here.push(*ip);
        }
    }
    if here.is_empty() {
        return Err(Refusal::NoAddress);
    }
    let mut most = Vec::new();
    for port in first..first + PORTS {
        let bound: Vec<StdListener> = here.iter().filter_map(|ip| listen(ip, port)).collect();
        if bound.len() > most.len() {
            most = bound;
        }
        if most.len() == here.len() {
            break;
        }
    }
    if most.is_empty() {
        return Err(Refusal::PortsTaken(first, first + PORTS - 1));
    }
    Ok(most)
}

async fn end_after(offer: Arc<Offer>, lasts: Duration) {
    let mut over = offer.over.subscribe();
    tokio::select! {
        _ = over.wait_for(|over| *over) => {}
        () = sleep(lasts) => offer.end(&mut offer.state()),
    }
}

/// Takes connections until the offer is over, which closes the port. A connection that is there then
/// goes on: its computer hears how it ended.
async fn listen(offer: Arc<Offer>, listener: TcpListener, room: Arc<Semaphore>) {
    let mut over = offer.over.subscribe();
    loop {
        let accepted = tokio::select! {
            _ = over.wait_for(|over| *over) => return,
            accepted = listener.accept() => accepted,
        };
        let Ok((stream, from)) = accepted else {
            // No file handle is free. The next moment one can be.
            sleep(Duration::from_millis(50)).await;
            continue;
        };
        if !talk::is_near(from) {
            continue;
        }
        let Ok(permit) = Arc::clone(&room).try_acquire_owned() else {
            continue;
        };
        let offer = Arc::clone(&offer);
        tokio::spawn(async move {
            let _permit = permit;
            meet(stream, offer).await;
        });
    }
}

async fn meet(stream: TcpStream, offer: Arc<Offer>) {
    let Some(address) = talk::own_address(&stream) else {
        return;
    };
    let _ = stream.set_nodelay(true);
    let Ok(knock) = Knock::read(stream).await else {
        return;
    };
    match offer.judge(&knock) {
        Ok(proven) => {
            if let Ok(line) = knock.welcome(proven).await {
                talk::answer(line, address, offer).await;
            }
        }
        Err(why) => knock.turn_away(why).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        pair::{ClientCode, HostCode},
        wire::Channel,
    };
    use std::path::Path;

    const LOCAL: Ipv4Addr = Ipv4Addr::LOCALHOST;

    /// The first of eight ports that are free now, away from those of a LEMON and of the system.
    fn free_ports() -> u16 {
        static NEXT: Mutex<u16> = Mutex::new(0);
        let mut next = NEXT.lock().unwrap();
        let start = 20_000 + (std::process::id() % 1000) as u16 * 8;
        loop {
            let first = start + *next * PORTS;
            *next += 1;
            let is_free = |port| StdListener::bind((LOCAL, port)).is_ok();
            if (first..first + PORTS).all(is_free) {
                return first;
            }
        }
    }

    fn here(root: &Path) -> Here {
        Here {
            root: root.to_owned(),
            key: [9; 32],
            port: 47100,
        }
    }

    fn ask(name: &str) -> Ask {
        Ask {
            name: name.to_owned(),
            addresses: vec![LOCAL],
            replace: None,
        }
    }

    async fn tries(address: SocketAddrV4, key: &[u8; 32]) -> Option<Turned> {
        let stream = TcpStream::connect(address).await.ok()?;
        Channel::with_code(stream, key).await.err().flatten()
    }

    #[test]
    fn an_offer_listens_at_every_address_of_this_computer_on_the_first_port_that_is_free() {
        let first = free_ports();
        let absent = Ipv4Addr::new(10, 255, 255, 254);
        let public = Ipv4Addr::new(8, 8, 8, 8);
        let ports = |addresses: &[Ipv4Addr]| {
            bind(addresses, first).map(|bound| {
                (bound.iter())
                    .map(|listener| listener.local_addr().unwrap().port())
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(ports(&[absent, LOCAL, public, LOCAL]), Ok(vec![first]));
        for none in [&[][..], &[absent], &[public], &[Ipv4Addr::UNSPECIFIED]] {
            assert_eq!(ports(none), Err(Refusal::NoAddress), "{none:?}");
        }
        let mut taken: Vec<_> = (first..first + 3)
            .map(|port| StdListener::bind((LOCAL, port)).unwrap())
            .collect();
        assert_eq!(ports(&[LOCAL]), Ok(vec![first + 3]));
        taken.extend(
            (first + 3..first + PORTS).map(|port| StdListener::bind((LOCAL, port)).unwrap()),
        );
        let refused = Refusal::PortsTaken(first, first + 7);
        assert_eq!(ports(&[LOCAL]), Err(refused));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn an_address_whose_ports_are_taken_does_not_keep_the_others_from_listening() {
        let first = free_ports();
        let second = Ipv4Addr::new(127, 0, 0, 2);
        let bound = |addresses: &[Ipv4Addr]| -> Vec<std::net::SocketAddr> {
            let bound = bind(addresses, first).unwrap();
            bound
                .iter()
                .map(|listener| listener.local_addr().unwrap())
                .collect()
        };
        // One port for all of them, as long as there is one.
        let _held = StdListener::bind((LOCAL, first)).unwrap();
        let both = bound(&[LOCAL, second]);
        assert_eq!(
            both,
            [(LOCAL, first + 1).into(), (second, first + 1).into()]
        );
        let _rest: Vec<_> = (first + 1..first + PORTS)
            .map(|port| StdListener::bind((LOCAL, port)).unwrap())
            .collect();
        assert_eq!(bound(&[LOCAL, second]), [(second, first).into()]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn however_many_try_at_once_three_wrong_codes_are_the_most() {
        let dir = tempfile::tempdir().unwrap();
        let offers = Offers::default();
        let shown = offers
            .open(here(dir.path()), ask("desktop"), free_ports())
            .ok()
            .unwrap();
        let address: SocketAddrV4 = shown.addresses[0].parse().unwrap();
        let tried: Vec<_> = (0..12u8)
            .map(|n| tokio::spawn(async move { tries(address, &[n; 32]).await }))
            .collect();
        let mut heard = Vec::new();
        for one in tried {
            heard.push(one.await.unwrap());
        }
        let count = |why| heard.iter().filter(|heard| **heard == Some(why)).count();
        assert_eq!(count(Turned::Code), 2, "{heard:?}");
        assert!(count(Turned::Ended) >= 1, "{heard:?}");
        assert!(offers.shown().is_none());
        // The right one comes too late, and the port closes.
        let key = ShortCode::read(&shown.code).unwrap().key();
        assert!(matches!(
            tries(address, &key).await,
            None | Some(Turned::Ended)
        ));
        let closed = async {
            while TcpStream::connect(address).await.is_ok() {
                sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(5), closed)
            .await
            .unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_offer_pairs_with_one_computer_and_with_none_after_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("here");
        let offers = Offers::default();
        let first = free_ports();
        let open = || {
            let shown = offers.open(here(&root), ask("desktop"), first);
            assert!(shown.is_ok());
            offers.slot().clone().unwrap()
        };
        let other = |n: u8| {
            let key = [n; 32];
            Other {
                name: "laptop".to_owned(),
                client: ClientCode {
                    address: LOCAL,
                    port: 47100,
                    key,
                },
                host: HostCode::new(LOCAL, LOCAL, 47100, key, &[9; 32]),
            }
        };
        // Two that proved the code at once: the first one that is written ends the offer.
        let offer = open();
        assert!(offer.use_up(&other(1)).is_ok());
        assert_eq!(offer.use_up(&other(2)), Err(Refusal::Ended));
        let offer = open();
        offers.cancel();
        assert_eq!(offer.use_up(&other(3)), Err(Refusal::Ended));
        let paired = crate::pair::list(&root).unwrap();
        assert_eq!((paired.clients.len(), paired.hosts.len()), (1, 1));
        assert_eq!(paired.hosts[0].key, [1; 32]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_offer_is_answered_until_it_ends_and_the_next_one_has_another_code() {
        let dir = tempfile::tempdir().unwrap();
        let offers = Offers::default();
        let first = free_ports();
        let open = |ask| offers.open(here(dir.path()), ask, first).ok().unwrap();
        assert!(offers.shown().is_none());
        let shown = open(ask("desktop"));
        assert!(ShortCode::read(&shown.code).is_some());
        let left = shown.until - now_ms();
        assert!((590_000..=600_000).contains(&left), "{left} ms");
        // What the person wants now counts for the one that is open.
        let replace = Some("h-0123456789abcdef".to_owned());
        let again = open(Ask {
            replace: replace.clone(),
            ..ask("laptop")
        });
        assert!(again == shown && offers.shown() == Some(again));
        let offer = offers.slot().clone().unwrap();
        {
            let state = offer.state();
            assert_eq!((&*state.name, &state.replace), ("laptop", &replace));
        }
        offers.cancel();
        offers.cancel();
        assert!(offers.shown().is_none());
        assert!(offer.is_over(&offer.state()));
        assert!(open(ask("desktop")).code != shown.code);
    }
}
