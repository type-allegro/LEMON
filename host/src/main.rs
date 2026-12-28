use anyhow::{Context, Result, bail, ensure};
use lemonade_host::{
    domain::PROTOCOL,
    log,
    rpc::Host,
    transport, why,
    wire::{self, Identity, Link, LinkError},
    worker::{MAX_HOLD_MS, ProcessLauncher},
};
use std::{env, path::PathBuf, sync::Arc, time::Duration};

/// How long a stopping host waits for its agents and the journal. With what follows it stays
/// inside the 10 s of `lemonade-host stop`.
const CLOSE_WITHIN: Duration = Duration::from_secs(7);

mod cli;
/// `lemonade-host end`, which ends a program of the window on Windows (docs/desktop.md section 4.2).
#[path = "cli/lemon/end.rs"]
mod end;
/// `lemonade-host front`, the way of the window to the front on Windows (docs/desktop.md section 5.7).
#[path = "cli/lemon/front.rs"]
mod front;
/// `lemonade-host start`, the Windows start of `serve` (docs/extension.md section 2.3).
#[path = "cli/lemon/launch.rs"]
mod launch;
/// The `lemon` command of docs/extension.md section 21.1 (slice S16).
#[path = "cli/lemon.rs"]
mod lemon;

fn main() {
    let result = run();
    if let Err(error) = &result {
        // In the log what is below it says why.
        if log::is_open() {
            eprintln!("LEMON host: {error:#}");
        } else {
            eprintln!("LEMON host: {error}");
        }
    }
    log::close();
    if result.is_err() {
        std::process::exit(1);
    }
}

/// How long every stand-in worker of this host waits before it replies. Only
/// tests set it. A project cannot.
fn stand_in_hold() -> Result<u32> {
    let Some(text) = env::var_os("LEMON_STAND_IN_HOLD_MS") else {
        return Ok(0);
    };
    text.to_str()
        .filter(|text| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|text| text.parse().ok())
        .filter(|&ms| ms <= MAX_HOLD_MS)
        .context("Invalid LEMON_STAND_IN_HOLD_MS")
}

/// Whether this host may start `claude` and `codex`. `LEMON_EXTERNAL_PROVIDERS=off`
/// turns them off for the whole process: tests set it so that no test can call out.
fn external_providers() -> Result<bool> {
    match env::var_os("LEMON_EXTERNAL_PROVIDERS") {
        None => Ok(true),
        Some(text) if text == "on" => Ok(true),
        Some(text) if text == "off" => Ok(false),
        Some(_) => bail!("Invalid LEMON_EXTERNAL_PROVIDERS"),
    }
}

fn run() -> Result<()> {
    let mut raw: Vec<std::ffi::OsString> = env::args_os().skip(1).collect();
    // The host binary copied as `lemon` is the `lemon` command; `--as-host` makes it the host again.
    if env::current_exe().is_ok_and(|exe| lemon::invoked_as_lemon(exe.as_os_str())) {
        if raw.first().is_some_and(|first| first == lemon::AS_HOST) {
            raw.remove(0);
        } else {
            std::process::exit(lemon::main(raw));
        }
    }
    let mut args = raw.into_iter();
    let command = args.next().context(
        "Use serve, start, end, front, client, identity, hook, record, note, pair, status, stop or mcp",
    )?;
    if command == lemonade_host::runtime::STAND_IN_COMMAND {
        std::process::exit(lemonade_host::worker::stand_in(args));
    }
    if command == "stand-in-agent" {
        std::process::exit(lemonade_host::standin::stand_in_agent(args));
    }
    if command == "--version" {
        println!(
            "LEMON host {} / protocol {PROTOCOL}",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }
    if command == "--help" {
        println!(
            "lemonade-host serve|client|identity --root <absolute private data folder> [--link <profile.json>]
             lemonade-host serve --window on ...    (ends when no window needs it any more)
             lemonade-host hook <claude-code|codex|cursor>   (run by the agents' settings)
             lemonade-host start --root <folder>   (Windows: starts serve detached and exits)
             lemonade-host end --process <pid>     (Windows: ends a process of its starter with all below it)
             lemonade-host front --window <handle> (Windows: puts a window of its starter in front)
             lemonade-host why --root <folder>     (says why serve does not start there)
             lemonade-host client --root <folder> --host <label or ref of a paired host>
             lemonade-host record --root <folder> --source <claude-code|codex|cursor> [--phase pre|post]
             lemonade-host note --key <short name> --value <what you assumed> [--why <reason>] [--paths <p>,...]
             lemonade-host pair code|add|list|remove|rotate [--root <folder>] [--json]
             lemonade-host status [--watch] [--json] [--root <folder>]
             lemonade-host stop [--root <folder>]
             lemonade-host mcp [--root <folder>] [--session <LEMON session id>]
             lemonade-host stand-in-agent --tool <claude-code|codex> --script <file>"
        );
        return Ok(());
    }
    if command == "start" {
        std::process::exit(launch::main(args));
    }
    if command == "end" {
        std::process::exit(end::main(args));
    }
    if command == "front" {
        std::process::exit(front::main(args));
    }
    if command == "hook" {
        lemonade_host::hook::leave(lemonade_host::hook::main(args));
    }
    if command == "record" {
        std::process::exit(cli::record(args));
    }
    if command == "note" {
        std::process::exit(cli::note(args));
    }
    if command == "pair" {
        std::process::exit(cli::pair(args));
    }
    if command == "status" {
        std::process::exit(cli::status(args));
    }
    if command == "stop" {
        std::process::exit(cli::stop(args));
    }
    if command == "mcp" {
        std::process::exit(lemonade_host::mcp::main(args));
    }
    let mut data = None;
    let mut profile = None;
    let mut paired = None;
    let mut window = false;
    while let Some(key) = args.next() {
        let value = args.next().context("Missing argument")?;
        if key == "--root" && data.is_none() {
            data = Some(PathBuf::from(value));
        } else if key == "--link" && profile.is_none() && paired.is_none() {
            profile = Some(Link::load(&PathBuf::from(value))?);
        } else if key == "--host" && command == "client" && profile.is_none() && paired.is_none() {
            paired = Some(value);
        } else if key == "--window" && command == "serve" && !window && value == "on" {
            window = true;
        } else {
            bail!("Invalid argument")
        }
    }
    let root = data.context("Provide --root with a private LEMON data folder")?;
    ensure!(
        root.is_absolute() && root.parent().is_some(),
        "Invalid data root"
    );
    if let Some(name) = paired {
        // `--host L` is `--link <root>/hosts/<ref>.json`. An unknown name is a sentence.
        let path = match cli::host_profile(&root, &name.to_string_lossy()) {
            Ok(path) => path,
            Err(sentence) => {
                eprintln!("{sentence}");
                std::process::exit(1);
            }
        };
        profile = Some(Link::load(&path)?);
    }
    if command == "identity" {
        wire::private_dir(&root)?;
        println!("{}", hex::encode(Identity::open(&root)?.public));
        return Ok(());
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .enable_all()
        .build()?;
    if command == "client" {
        wire::private_dir(&root)?;
        let result = runtime.block_on(transport::client(&root, profile));
        runtime.shutdown_background();
        // The five ways a link fails have their own exit code and sentence
        // (docs/remote.md, section 4). Nothing else is printed.
        if let Err(error) = &result
            && let Some(failure) = LinkError::of(error)
        {
            eprintln!("{failure}");
            std::process::exit(failure.exit_code());
        }
        return result;
    }
    if command == "why" {
        let tried =
            transport::claim(&root).and_then(|_lock| runtime.block_on(Host::try_to_start(&root)));
        if let Err(error) = tried {
            println!("{}", serde_json::to_string(&why::sentence(&root, &error))?);
        }
        return Ok(());
    }
    ensure!(command == "serve", "Unknown host command");
    lemonade_host::job::enter();
    if window {
        log::open_for(&root);
    }
    let launcher = ProcessLauncher {
        hold_ms: stand_in_hold()?,
        external: external_providers()?,
        ..ProcessLauncher::new(env::current_exe()?)
    };
    let lock = transport::claim(&root)?;
    // How long the requests that still run may take once nothing is served any more.
    let mut rest = Duration::from_secs(1);
    let result = runtime.block_on(async {
        let (stop, mut stopping) = tokio::sync::watch::channel(false);
        let service = Arc::new(Host::open_for(&root, stop, Arc::new(launcher), window)?);
        // The OTLP receiver lives as long as `serve` (section 21.3).
        let _otlp = service.start_otlp();
        let links = service.links();
        let ending = Arc::clone(&service);
        let alone = Arc::clone(&service);
        tokio::select! {
            result=transport::serve_with(&root,profile,service,links)=>result,
            // The host serves until its agents are gone (section 2.3): what they still ask is
            // answered. An import that holds the journal is not waited for longer than this.
            _=async {
                // A stop, a root folder that is gone so that nobody can reach this host any more,
                // or, for the host of a window, no window and nothing left to do.
                tokio::select! {
                    _ = stopping.changed() => (),
                    () = transport::root_gone(&root, transport::ROOT_LOOK) => (),
                    () = alone.unattended(), if window => (),
                }
                let agents = tokio::task::spawn_blocking(move || ending.close());
                let answered = tokio::time::sleep(Duration::from_millis(150));
                let (closed, ()) = tokio::join!(tokio::time::timeout(CLOSE_WITHIN, agents), answered);
                if closed.is_err() {
                    // The host waited for that work already.
                    rest = Duration::ZERO;
                }
            }=>Ok(())
        }
    });
    // A request that still waits (an approval, a question, a start) is not waited for: nothing it
    // would answer was acknowledged, and an unfinished write of the journal is rolled back.
    runtime.shutdown_timeout(rest);
    // `lemonade-host stop` takes the lock as the proof that this process is gone, so only the end of
    // the process gives it back.
    std::mem::forget(lock);
    result
}
