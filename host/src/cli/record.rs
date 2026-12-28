//! `lemonade-host record --root <dir> --source <claude-code|codex|cursor> [--phase pre|post]`
//! (docs/extension.md section 5.1). It never fails its caller: exit code 0, and the only output
//! is the answer of sections 5.6 and 5.7.
use super::args::{Spec, parse};
use std::{ffi::OsString, path::PathBuf};

const RECORD: Spec = Spec {
    values: &["--root", "--source", "--phase"],
    switches: &[],
    required: &["--root", "--source"],
};

pub fn record(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    if let Ok(parsed) = parse(&args, &RECORD)
        && let (Some(root), Some(source)) = (parsed.value("--root"), parsed.value("--source"))
    {
        let phase = parsed.value("--phase").unwrap_or("post");
        lemonade_host::journal::record_main(
            PathBuf::from(root),
            source.to_owned(),
            phase.to_owned(),
        );
    }
    0
}
