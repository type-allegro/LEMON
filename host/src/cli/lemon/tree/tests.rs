use super::*;
use std::{
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

fn one(pid: u32, parent: u32, began: i64) -> Seen {
    Seen { pid, parent, began }
}

#[test]
fn a_child_was_made_after_its_parent() {
    let root = one(40, 8, 1_000);
    let child = one(44, 40, 1_000);
    let grandchild = one(48, 44, 1_200);
    // The parents of these ended long ago, and their numbers are used again.
    let stranger = one(52, 40, 999);
    let of_stranger = one(56, 52, 1_500);
    let older = one(60, 44, 500);
    let list = [grandchild, of_stranger, stranger, older, child, root];
    assert_eq!(below(&[root], &list), [child, grandchild]);
    assert_eq!(below(&[root, child], &list), [grandchild]);
    assert_eq!(below(&[grandchild], &list), []);
}

#[test]
fn numbers_that_go_in_a_circle_come_to_an_end() {
    let (a, b) = (one(40, 44, 7), one(44, 40, 7));
    assert_eq!(below(&[a], &[a, b]), [b]);
}

#[test]
fn a_tree_of_three_is_ended_whole() {
    let mut root = Command::new("cmd.exe")
        .raw_arg("/d /s /c \"cmd /d /c \"ping -n 60 127.0.0.1 >nul\" & ping -n 60 127.0.0.1 >nul\"")
        .stdout(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .unwrap();
    let top = seen(root.id()).unwrap();
    let until = Instant::now() + Duration::from_secs(20);
    let tree = loop {
        let list: Vec<Seen> = process::all().into_iter().filter_map(seen).collect();
        let tree = below(&[top], &list);
        // The second `cmd` and its `ping`, and perhaps the console they share.
        if tree.iter().any(|one| one.parent != top.pid) {
            break tree;
        }
        assert!(Instant::now() < until, "{tree:?}");
        thread::sleep(Duration::from_millis(20));
    };
    let held: Vec<Held> = tree.into_iter().filter_map(Held::of).collect();
    assert!(end_below(Held::of(top).unwrap()));
    assert!(held.iter().all(|one| one.is_gone(0)));
    assert!(root.try_wait().unwrap().is_some());
}

#[test]
fn only_a_process_of_the_starter_is_ended() {
    let mut child = Command::new("ping")
        .args(["-n", "60", "127.0.0.1"])
        .stdout(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .unwrap();
    // A child of this test, whose starter is another program.
    assert!(end(child.id()).is_err());
    assert!(end(process::own()).is_err());
    assert!(child.try_wait().unwrap().is_none());
    child.kill().unwrap();
    child.wait().unwrap();
}
