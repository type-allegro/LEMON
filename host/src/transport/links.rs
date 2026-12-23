//! The link registry: what this host knows about each paired client, for
//! `host.status`. It is cheap to clone, shared by every clone, and written
//! only by the dial tasks. Reading it never waits for the network.
use super::log::Event;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkState {
    /// A channel is live.
    Connected,
    /// No channel: the client does not listen, or the last one ended.
    Away,
    /// TCP connected, but the client did not prove the pinned key.
    Refused,
}

/// One peer as `host.status` shows it. The JSON is the shape of `LinkStatus`
/// in `ui/remote.ts`; `reason` is for Rust callers and is not serialized.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkSnapshot {
    /// The ref of the client, `c-` and 16 hex digits.
    #[serde(rename = "peer")]
    pub reference: String,
    pub label: String,
    pub fingerprint: String,
    pub state: LinkState,
    /// Host clock, Unix milliseconds, when the peer entered this state.
    pub since: u64,
    /// Host clock, Unix milliseconds, of the latest successful handshake.
    pub last_connected: Option<u64>,
    /// The latest event that set the state.
    #[serde(skip)]
    pub reason: Event,
}

#[derive(Clone, Default)]
pub struct Links {
    peers: Arc<Mutex<BTreeMap<String, LinkSnapshot>>>,
}

impl std::fmt::Debug for Links {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Links").finish_non_exhaustive()
    }
}

impl Links {
    pub fn new() -> Self {
        Self::default()
    }

    /// Every peer, sorted by label (ignoring case) and then ref.
    pub fn snapshot(&self) -> Vec<LinkSnapshot> {
        let mut all: Vec<_> = self.lock().values().cloned().collect();
        all.sort_by(|a, b| {
            (a.label.to_lowercase(), &a.reference).cmp(&(b.label.to_lowercase(), &b.reference))
        });
        all
    }

    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, LinkSnapshot>> {
        self.peers.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new peer starts away.
    pub(super) fn add(&self, reference: &str, label: &str, fingerprint: &str, at: u64) {
        self.lock().insert(
            reference.to_owned(),
            LinkSnapshot {
                reference: reference.to_owned(),
                label: label.to_owned(),
                fingerprint: fingerprint.to_owned(),
                state: LinkState::Away,
                since: at,
                last_connected: None,
                reason: Event::Added,
            },
        );
    }

    pub(super) fn remove(&self, reference: &str) {
        self.lock().remove(reference);
    }

    /// The peer's file changed and its task restarts: it takes the new label,
    /// and leaves `connected` or `refused` for `away`. Returns the old state.
    pub(super) fn restart(&self, reference: &str, label: &str, at: u64) -> Option<LinkState> {
        let mut peers = self.lock();
        let peer = peers.get_mut(reference)?;
        let old = peer.state;
        label.clone_into(&mut peer.label);
        if old != LinkState::Away {
            peer.state = LinkState::Away;
            peer.since = at;
            peer.reason = if old == LinkState::Connected {
                Event::Closed
            } else {
                Event::Added
            };
        }
        Some(old)
    }

    /// A handshake succeeded. Returns whether the peer was already connected,
    /// which makes the new channel a supersede.
    pub(super) fn connected(&self, reference: &str, at: u64) -> Option<bool> {
        let mut peers = self.lock();
        let peer = peers.get_mut(reference)?;
        let was = peer.state == LinkState::Connected;
        peer.state = LinkState::Connected;
        peer.since = at;
        peer.last_connected = Some(at);
        peer.reason = if was {
            Event::Superseded
        } else {
            Event::Connected
        };
        Some(was)
    }

    /// The live channel ended. Returns whether the state changed.
    pub(super) fn away(&self, reference: &str, at: u64) -> bool {
        self.set(reference, LinkState::Away, Event::Closed, at)
    }

    /// A handshake failed while no channel was live. Returns whether the state changed.
    pub(super) fn refused(&self, reference: &str, at: u64) -> bool {
        self.set(reference, LinkState::Refused, Event::Refused, at)
    }

    fn set(&self, reference: &str, state: LinkState, reason: Event, at: u64) -> bool {
        let mut peers = self.lock();
        match peers.get_mut(reference) {
            Some(peer) if peer.state != state => {
                peer.state = state;
                peer.since = at;
                peer.reason = reason;
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const A: &str = "c-1a2b3c4d5e6f7a8b";
    const B: &str = "c-0000000000000001";

    #[test]
    fn the_snapshot_is_the_shape_of_link_status() {
        let links = Links::new();
        links.add(A, "laptop", "1A2B-3C4D-5E6F-7A8B", 10);
        let value = serde_json::to_value(links.snapshot()).unwrap();
        assert_eq!(
            value,
            json!([{
                "peer": A,
                "label": "laptop",
                "fingerprint": "1A2B-3C4D-5E6F-7A8B",
                "state": "away",
                "since": 10,
                "lastConnected": null
            }])
        );
        links.connected(A, 20);
        let value = serde_json::to_value(links.snapshot()).unwrap();
        assert_eq!(value[0]["state"], "connected");
        assert_eq!(value[0]["lastConnected"], 20);
        links.refused(A, 30);
        links.away(A, 40);
        links.refused(A, 50);
        let value = serde_json::to_value(links.snapshot()).unwrap();
        assert_eq!(value[0]["state"], "refused");
        assert_eq!(value[0]["since"], 50);
        // The time of the last handshake survives a later state.
        assert_eq!(value[0]["lastConnected"], 20);
    }

    #[test]
    fn states_follow_the_events_and_since_only_moves_on_a_change() {
        let links = Links::new();
        links.add(A, "laptop", "F", 1);
        assert_eq!(links.connected(A, 2), Some(false));
        let peer = &links.snapshot()[0];
        assert_eq!(
            (peer.state, peer.since, peer.reason),
            (LinkState::Connected, 2, Event::Connected)
        );
        // A second handshake while connected is a supersede and stays connected.
        assert_eq!(links.connected(A, 3), Some(true));
        let peer = &links.snapshot()[0];
        assert_eq!(
            (peer.state, peer.since, peer.reason),
            (LinkState::Connected, 3, Event::Superseded)
        );
        assert!(links.away(A, 4));
        assert!(!links.away(A, 5), "no change, no new since");
        assert_eq!(links.snapshot()[0].since, 4);
        assert!(links.refused(A, 6));
        assert_eq!(links.snapshot()[0].reason, Event::Refused);
        assert_eq!(links.restart(A, "renamed", 7), Some(LinkState::Refused));
        let peer = &links.snapshot()[0];
        assert_eq!(
            (peer.label.as_str(), peer.state, peer.since),
            ("renamed", LinkState::Away, 7)
        );
        links.remove(A);
        assert!(links.snapshot().is_empty());
        assert_eq!(links.connected(A, 8), None, "an unknown peer is ignored");
    }

    #[test]
    fn clones_share_one_registry_and_are_sorted_by_label() {
        let links = Links::new();
        let other = links.clone();
        links.add(A, "zeta", "F", 1);
        other.add(B, "Alpha", "F", 1);
        let labels: Vec<_> = other.snapshot().into_iter().map(|p| p.label).collect();
        assert_eq!(labels, ["Alpha", "zeta"]);
    }
}
