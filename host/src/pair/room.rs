//! What another computer gets on this one when the two pair (docs/remote.md section 11): a name, a port,
//! and its two files, in `peers/` and in `hosts/`.
use super::{
    ClientCode, Entry, HostCode, MAX_CLIENTS, MAX_HOSTS, MAX_LABEL, PairError, files, folder,
    is_ref, list, profile_path, settle, stage, talk::Refusal, write_profile,
};
use crate::wire::{self, Link, Role, ref_of};
use std::{
    fs,
    io::ErrorKind,
    path::Path,
    sync::{Mutex, PoisonError},
};

/// How many ports there are to choose from, from the first one on.
pub const PORTS: u16 = 8;

/// Held while the two files of a computer are written or go: an offer and a join can end at once.
static WRITING: Mutex<()> = Mutex::new(());

/// Whether `text` has the form of the `ref` of a paired computer, as `pair.list` names it.
pub fn is_computer(text: &str) -> bool {
    is_ref(text, Some(Role::Host))
}

/// The `ref` of the same computer in the other folder: both have the sixteen digits of its one key.
fn in_role(reference: &str, role: Role) -> String {
    format!("{}{}", role.letter(), &reference[1..])
}

/// What stays beside the computer that comes: everybody but itself and the one it replaces.
pub struct Room {
    clients: Vec<Entry>,
    hosts: Vec<Entry>,
}

impl Room {
    /// Refused when the computer with this key would be one more than LEMON keeps.
    pub fn beside(root: &Path, key: &[u8; 32], replace: Option<&str>) -> Result<Self, Refusal> {
        let listing = list(root)?;
        let stays = |entry: &Entry| {
            entry.key != *key
                && replace.is_none_or(|old| in_role(old, entry.role) != entry.reference)
        };
        let mut room = Self {
            clients: listing.clients,
            hosts: listing.hosts,
        };
        room.clients.retain(stays);
        room.hosts.retain(stays);
        if room.clients.len() >= MAX_CLIENTS {
            return Err(Refusal::FullHere(MAX_CLIENTS));
        }
        if room.hosts.len() >= MAX_HOSTS {
            return Err(Refusal::FullHere(MAX_HOSTS));
        }
        Ok(room)
    }

    /// The name as it is, or with the first number behind it that makes it another one than the names
    /// that are there. It never gets longer than a label may be.
    pub fn name(&self, wanted: &str) -> String {
        let is_taken = |name: &str| {
            let name = name.to_lowercase();
            (self.clients.iter().chain(&self.hosts)).any(|e| e.label().to_lowercase() == name)
        };
        let mut name = wanted.to_owned();
        let mut number = 1;
        while is_taken(&name) {
            number += 1;
            let behind = format!(" {number}");
            let fits = wanted.floor_char_boundary(MAX_LABEL - behind.len());
            name = format!("{}{behind}", wanted[..fits].trim_end());
        }
        name
    }

    pub fn is_free(&self, port: u16) -> bool {
        self.hosts.iter().all(|entry| entry.link.port != port)
    }

    /// The first port from `first` on at which no other paired computer is awaited. There is one: at most
    /// seven of them stay.
    pub fn port(&self, first: u16) -> u16 {
        (first..first + PORTS)
            .find(|port| self.is_free(*port))
            .unwrap_or(first)
    }
}

/// Everything this computer has to know of the other one before it writes a file.
pub struct Other {
    /// How it names itself, checked.
    pub name: String,
    pub client: ClientCode,
    /// The code the other computer made for this one.
    pub host: HostCode,
}

/// Writes the other computer into `peers/` and `hosts/` and takes the files of the one it replaces away.
/// It is in both folders after this, or as it was before.
pub fn keep(root: &Path, other: &Other, replace: Option<&str>) -> Result<Entry, Refusal> {
    let _alone = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let key = other.client.key;
    let room = Room::beside(root, &key, replace)?;
    // Another computer was paired at the same moment and has the port that was promised to this one.
    if !room.is_free(other.host.port) {
        return Err(Refusal::Cut);
    }
    let name = room.name(&other.name);
    let as_client = Link {
        name: name.clone(),
        client: other.client.address,
        host: other.host.client,
        port: other.client.port,
        peer_key: hex::encode(key),
    };
    let as_host = Link {
        name,
        client: other.host.client,
        host: other.host.host,
        port: other.host.port,
        peer_key: hex::encode(key),
    };
    write_both(root, &key, &as_client, &as_host)?;
    let reference = ref_of(Role::Host, &key);
    if let Some(old) = replace.filter(|old| *old != reference) {
        // The new pairing stands whatever becomes of the old files: one that stays is still in the list.
        let _ = remove_both(root, old);
    }
    Ok(Entry {
        role: Role::Host,
        reference,
        key,
        link: as_host,
    })
}

fn write_both(root: &Path, key: &[u8; 32], client: &Link, host: &Link) -> Result<(), PairError> {
    let peers = root.join(folder(Role::Client));
    let hosts = root.join(folder(Role::Host));
    for dir in [root, &peers, &hosts] {
        wire::private_dir(dir).map_err(files)?;
    }
    // A full disk shows here, before anything has changed.
    let (new_client, new_host) = (stage(&peers, client)?, stage(&hosts, host)?);
    let reference = ref_of(Role::Client, key);
    let path = profile_path(&peers, &reference);
    let before = Link::load(&path).ok();
    settle(new_client, &path)?;
    let done = settle(new_host, &profile_path(&hosts, &ref_of(Role::Host, key)));
    if done.is_err() {
        let _ = match before {
            Some(link) => write_profile(&peers, &reference, &link),
            None => fs::remove_file(&path).map_err(files),
        };
    }
    done
}

/// `pair.remove`: takes the two files of a computer away. One that is not there is no error.
pub fn forget(root: &Path, reference: &str) -> Result<(), PairError> {
    let _alone = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    remove_both(root, reference)
}

fn remove_both(root: &Path, reference: &str) -> Result<(), PairError> {
    // The folder of the clients first: that is the one this host dials.
    for role in [Role::Client, Role::Host] {
        let path = profile_path(&root.join(folder(role)), &in_role(reference, role));
        match fs::remove_file(path) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(files(e)),
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    const HERE: Ipv4Addr = Ipv4Addr::new(192, 168, 0, 7);
    const THERE: Ipv4Addr = Ipv4Addr::new(192, 168, 0, 8);
    const ME: [u8; 32] = [99; 32];

    fn other(n: u8, name: &str, port: u16) -> Other {
        let key = [n; 32];
        Other {
            name: name.to_owned(),
            client: ClientCode {
                address: THERE,
                port: 47100,
                key,
            },
            host: HostCode::new(THERE, HERE, port, key, &ME),
        }
    }

    fn computer(n: u8) -> String {
        ref_of(Role::Host, &[n; 32])
    }

    /// Name and port of every file in both folders.
    fn both(root: &Path) -> [Vec<(String, u16)>; 2] {
        let listing = list(root).unwrap();
        assert!(listing.damaged.is_empty());
        [listing.clients, listing.hosts].map(|entries| {
            (entries.into_iter())
                .map(|e| (e.label().to_owned(), e.link.port))
                .collect()
        })
    }

    #[test]
    fn a_computer_is_in_both_folders_as_pair_add_writes_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("here");
        let kept = keep(&root, &other(1, "desktop", 47103), None).unwrap();
        assert_eq!(kept.reference, computer(1));
        let listing = list(&root).unwrap();
        assert_eq!(listing.hosts, [kept]);
        let client = &listing.clients[0].link;
        assert_eq!(
            (client.client, client.host, client.port),
            (THERE, HERE, 47100)
        );
        let host = &listing.hosts[0].link;
        assert_eq!((host.client, host.host, host.port), (HERE, THERE, 47103));
        forget(&root, &computer(1)).unwrap();
        forget(&root, &computer(1)).unwrap();
        assert_eq!(both(&root), [vec![], vec![]]);
    }

    #[test]
    fn a_name_that_is_taken_gets_the_next_number_and_stays_a_label() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("here");
        let long = "é".repeat(32);
        for (n, name, expected) in [
            (1, "desktop", "desktop".to_owned()),
            (2, "Desktop", "Desktop 2".to_owned()),
            // The same computer again is not another one.
            (1, "desktop", "desktop".to_owned()),
            (2, "desktop", "desktop 2".to_owned()),
            (3, "desktop", "desktop 3".to_owned()),
        ] {
            let kept = keep(&root, &other(n, name, 47100 + u16::from(n)), None).unwrap();
            assert_eq!(kept.label(), expected);
        }
        forget(&root, &computer(1)).unwrap();
        keep(&root, &other(4, &long, 47104), None).unwrap();
        let kept = keep(&root, &other(5, &long, 47105), Some(&computer(3))).unwrap();
        assert_eq!(kept.label(), format!("{} 2", "é".repeat(31)));
        assert_eq!(
            super::super::check_label(kept.label()).unwrap(),
            kept.label()
        );
    }

    #[test]
    fn the_port_is_the_first_that_no_other_computer_has() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("here");
        let port = |n: u8, replace: Option<&str>| {
            Room::beside(&root, &[n; 32], replace).unwrap().port(47100)
        };
        assert_eq!(port(1, None), 47100);
        for (n, at) in [(1, 47100), (2, 47101), (3, 47103)] {
            keep(&root, &other(n, "x", at), None).unwrap();
        }
        assert_eq!(port(4, None), 47102);
        assert_eq!(port(1, None), 47100, "its own place");
        assert_eq!(
            port(4, Some(&computer(2))),
            47101,
            "the place of the replaced one"
        );
        // The port went to another computer while the two still talked.
        let late = keep(&root, &other(4, "late", 47103), None);
        assert_eq!(late.unwrap_err(), Refusal::Cut);
        assert_eq!(both(&root)[0].len(), 3);
    }

    #[test]
    fn a_limit_refuses_one_more_and_neither_the_same_nor_the_one_that_replaces() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("here");
        for n in 1..=4 {
            keep(&root, &other(n, "x", 47099 + u16::from(n)), None).unwrap();
        }
        let refused = |n: u8, replace: Option<&str>| Room::beside(&root, &[n; 32], replace).err();
        assert_eq!(refused(5, None), Some(Refusal::FullHere(4)));
        assert_eq!(refused(5, Some(&computer(9))), Some(Refusal::FullHere(4)));
        assert_eq!(refused(3, None), None);
        keep(&root, &other(5, "five", 47101), Some(&computer(2))).unwrap();
        let there: Vec<_> = list(&root)
            .unwrap()
            .hosts
            .into_iter()
            .map(|e| e.key[0])
            .collect();
        assert_eq!(there.len(), 4);
        assert!(there.contains(&5) && !there.contains(&2));
        // Hosts that were paired with the long codes alone count for their own limit.
        let hosts = dir.path().join("hosts-only");
        for n in 1..=8 {
            let link = Link {
                name: format!("h{n}"),
                client: HERE,
                host: THERE,
                port: 47099 + n,
                peer_key: hex::encode([n as u8; 32]),
            };
            let folder = hosts.join("hosts");
            wire::private_dir(&hosts).unwrap();
            wire::private_dir(&folder).unwrap();
            write_profile(&folder, &computer(n as u8), &link).unwrap();
        }
        let refused = |n: u8| Room::beside(&hosts, &[n; 32], None).err();
        assert_eq!(refused(9), Some(Refusal::FullHere(8)));
        assert_eq!(
            Room::beside(&hosts, &[8; 32], None)
                .ok()
                .unwrap()
                .port(47100),
            47107
        );
    }

    /// The second file cannot be written: a folder has its name.
    #[test]
    fn a_computer_is_in_both_folders_or_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("here");
        let in_the_way = root.join("hosts").join(format!("{}.json", computer(1)));
        fs::create_dir_all(in_the_way.join("full")).unwrap();
        #[cfg(unix)]
        for folder in [root.clone(), root.join("hosts")] {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let failed = keep(&root, &other(1, "desktop", 47100), None);
        assert_eq!(failed.unwrap_err(), Refusal::FilesHere);
        assert_eq!(fs::read_dir(root.join("peers")).unwrap().count(), 0);
        // One that the long codes made is as it was.
        let peers = root.join("peers");
        let before = Link {
            name: "before".to_owned(),
            client: THERE,
            host: HERE,
            port: 50000,
            peer_key: hex::encode([1; 32]),
        };
        let reference = ref_of(Role::Client, &[1; 32]);
        write_profile(&peers, &reference, &before).unwrap();
        assert!(keep(&root, &other(1, "desktop", 47100), None).is_err());
        assert_eq!(
            Link::load(&profile_path(&peers, &reference)).unwrap(),
            before
        );
        assert_eq!(
            fs::read_dir(&peers).unwrap().count(),
            1,
            "no temporary file stays"
        );
    }

    #[test]
    fn only_the_ref_of_a_computer_names_one() {
        assert!(is_computer(&computer(1)));
        for text in [
            "",
            "h-",
            "c-0123456789abcdef",
            "h-0123456789ABCDEF",
            "h-0123456789abcde/",
            "../x",
        ] {
            assert!(!is_computer(text), "{text:?}");
        }
    }
}
