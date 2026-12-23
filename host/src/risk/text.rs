//! The sentences of risk signals, as `{ code, args, text }` (docs/extension.md sections 6.13 and
//! 16.1). The English text is what logs and the CLI show; the extension maps the code.
use super::{
    rules::Why,
    seen::{Change, Seen},
};
use crate::{coded, coded::Coded};
use serde_json::json;

/// `14:25 UTC`: a time in the English text, for logs and the CLI.
fn clock(at: i64) -> String {
    let secs = at.div_euclid(1000).rem_euclid(86_400);
    format!("{:02}:{:02} UTC", secs / 3600, secs % 3600 / 60)
}

/// The sentence of one finding.
pub fn coded_text(why: &Why) -> Coded {
    match why {
        Why::Outside { path } => coded!(
            "risk.outsideWrite",
            json!({ "path": path }),
            format!("Writes outside the repository: {path}")
        ),
        // Section 6.13: `time` is the moment itself, and the UI writes it in the person's language.
        Why::Seen(Seen { path, change, at }) => match change {
            Change::Changed => coded!(
                "risk.outsideWrite.changed",
                json!({ "path": path, "time": at }),
                format!(
                    "Changed outside the repository while the command ran: {path} ({})",
                    clock(*at)
                )
            ),
            Change::Made => coded!(
                "risk.outsideWrite.made",
                json!({ "path": path, "time": at }),
                format!(
                    "Made outside the repository while the command ran: {path} ({})",
                    clock(*at)
                )
            ),
            Change::Deleted => coded!(
                "risk.outsideWrite.deleted",
                json!({ "path": path, "time": at }),
                format!(
                    "Deleted outside the repository while the command ran: {path} ({})",
                    clock(*at)
                )
            ),
        },
        Why::Delete { count } => coded!(
            "risk.massDelete",
            json!({ "count": count }),
            if *count == 1 {
                "Deletes 1 file".to_owned()
            } else {
                format!("Deletes {count} files")
            }
        ),
        Why::NetCommand { command } => coded!(
            "risk.network.command",
            json!({ "command": command }),
            format!("Network command: {command}")
        ),
        Why::NetUrl { host } => coded!(
            "risk.network.url",
            json!({ "host": host }),
            format!("Contacts {host}")
        ),
        Why::NetTool { tool } => coded!(
            "risk.network.tool",
            json!({ "tool": tool }),
            format!("Uses {tool}")
        ),
        Why::NetPermission { host } => coded!(
            "risk.network.permission",
            json!({ "host": host }),
            format!("Asks for network access to {host}")
        ),
        Why::SecretRead { file } => coded!(
            "risk.secret.read",
            json!({ "file": file }),
            format!("Reads {file}")
        ),
        Why::SecretWrite { file } => coded!(
            "risk.secret.write",
            json!({ "file": file }),
            format!("Writes {file}")
        ),
        Why::SecretSend { file } => coded!(
            "risk.secret.send",
            json!({ "file": file }),
            format!("Sends {file}")
        ),
        Why::SecretArg { file } => coded!(
            "risk.secret.arg",
            json!({ "file": file }),
            format!("Command names {file}")
        ),
        Why::ForcePush => coded!("risk.force.push", json!({}), "Force push"),
        Why::ForceReset => coded!(
            "risk.force.reset",
            json!({}),
            "Hard reset (git reset --hard)"
        ),
        Why::ForceClean => coded!("risk.force.clean", json!({}), "Forced clean (git clean -f)"),
        Why::ForceCheckout => coded!(
            "risk.force.checkout",
            json!({}),
            "Discards all changes (git checkout -- .)"
        ),
        Why::ForceRemove { path } => coded!(
            "risk.force.remove",
            json!({ "path": path }),
            format!("Forced recursive delete of {path}")
        ),
        Why::Dependencies { file, more } => match more.as_slice() {
            [] => coded!(
                "risk.dependencies.one",
                json!({ "file": file }),
                format!("Changes {file}")
            ),
            [other] => coded!(
                "risk.dependencies.two",
                json!({ "file": file, "other": other }),
                format!("Changes {file} and {other}")
            ),
            rest => coded!(
                "risk.dependencies.more",
                json!({ "file": file, "count": rest.len() }),
                format!("Changes {file} and {} more files", rest.len())
            ),
        },
    }
}
