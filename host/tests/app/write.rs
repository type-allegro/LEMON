//! What the journal tells of a file that the person saved in the file view (docs/desktop.md section 6.7).
//! The refusals and the disk are tried with the real host in `tests/app/write.test.mjs`.
use crate::events::Room;
use lemonade_host::domain::digest;
use serde_json::json;
use std::fs;

/// The journal has no version of the file and git does not know it: only the save itself says what it was.
#[test]
fn a_save_in_a_file_that_git_does_not_know_is_told_as_the_lines_that_changed() {
    let room = Room::new();
    let (before, after) = ("one\ntwo\nthree\n", "one\n2\nthree\n");
    fs::write(room.main.join("notes.txt"), before).unwrap();
    let params = json!({ "project": room.project, "path": "notes.txt", "text": after,
        "was": digest(before.as_bytes()), "change": room.rig.change() });
    let answer = room.rig.ok("file.write", params);
    assert_eq!(
        answer,
        json!({ "hash": digest(after.as_bytes()), "size": after.len() })
    );
    assert_eq!(
        fs::read_to_string(room.main.join("notes.txt")).unwrap(),
        after
    );

    let event = room.last("edit");
    assert_eq!(event["actor"], "person");
    assert_eq!(event["files"], json!(["notes.txt"]));
    assert_eq!(event["created"], json!([]));
    assert_eq!(event["lines"], json!({ "added": 1, "removed": 1 }));
    assert_eq!(room.of("edit").len(), 1);
}
