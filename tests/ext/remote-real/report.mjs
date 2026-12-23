// B06/desktop.md (docs/extension.md section 0) from what the two drivers saw. It writes down no
// address, account, code or token: hide() is the last step over the whole text.
import { loadBetween } from "./load.mjs";

const s = (ms) => (ms / 1000).toFixed(1) + " s";
const time = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19) + " UTC";
const short = (hash) => (hash && hash !== "absent" ? hash.slice(0, 12) : "absent");
const yes = (value) => (value ? "yes" : "NO");

function table(columns, rows) {
  const cell = (value) =>
    String(value ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ");
  return [
    "| " + columns.join(" | ") + " |",
    "| " + columns.map(() => "---").join(" | ") + " |",
    ...rows.map((row) => "| " + row.map(cell).join(" | ") + " |"),
  ].join("\n");
}

function hide(text, names) {
  let out = text;
  for (const name of names.filter((n) => n && n.length > 2)) out = out.split(name).join("[hidden]");
  return out
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, (all) =>
      all.startsWith("127.0.0.1") ? all : "[address]",
    )
    .replace(/\b(?:[0-9a-f]{1,4}:+){3,}[0-9a-f:]*[0-9a-f]\b/gi, "[address]")
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net\b/gi, "[address]")
    .replace(/[A-Za-z]:\\+Users\\+[^\\\s|"]+/g, "~")
    .replace(/lemon[ch]1[A-Za-z0-9-]+/g, "[pairing code]")
    .replace(/\b[0-9A-F]{4}(-[0-9A-F]{4}){3}\b/g, "[fingerprint]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/Bearer\s+\S+/g, "[hidden]");
}

const CAPTIONS = {
  "remote-connected": "The desktop's session on the laptop, its request waiting",
  "remote-approved":
    "The command was allowed from this laptop; the file it wrote on the desktop is under CHANGES",
  "remote-message": "The message from the laptop in the desktop's session",
  "remote-run": "The desktop's Run while both agents work",
  "remote-run-message": "The message from the laptop in the session of an agent of the Run",
  "remote-run-applied": "The Run applied, Approve pressed a second time",
  "remote-reconnecting": "The link cut: what was loaded stays, the answers are off",
  "remote-back": "Back: the missed events are loaded",
};

/**
 * B06/run.json: which run the pictures beside it are of. The final demo (tests/ext/demo.mjs) takes
 * them only when the commit and the hash of the VSIX are its own, and those of stand-ins never
 * for real ones.
 */
export function record({ commit, real, started, ended, vsix }) {
  const iso = (ms) => new Date(ms).toISOString();
  return (
    JSON.stringify({ commit, real, started: iso(started), ended: iso(ended), vsix }, null, 2) + "\n"
  );
}

/** What the desktop's own journal says of the session and the Run in the pictures. */
export function journalSection(f) {
  const clock = (at) => new Date(at).toISOString().slice(11, 19);
  const rowsOf = (sessions) =>
    table(
      ["Event", "UTC", "Session", "Kind", "What the journal says"],
      f.journal.rows
        .filter((row) => sessions.includes(row.session))
        .map((row) => ["#" + row.id, clock(row.at), "#" + row.session, row.kind, row.summary]),
    );
  const countedOf = (sessions) =>
    sessions
      .filter((id) => f.journal.counted[id])
      .map(
        (id) =>
          "session #" +
          id +
          ": " +
          Object.entries(f.journal.counted[id])
            .map(([kind, n]) => n + " × " + kind)
            .join(", "),
      )
      .join("; ");
  const counted = (sessions) =>
    countedOf(sessions) === ""
      ? []
      : ["", "Not listed, only counted: " + countedOf(sessions) + "."];
  return [
    "## What the desktop's journal says beside the pictures",
    "",
    "From `lemon events --json` on the desktop, after every session had ended; the times are the desktop's.",
    "",
    "### Session #" + f.first.session + ", until the end of the run",
    "",
    "Its pictures: remote-connected-dark.png, remote-approved-dark.png, remote-message-dark.png.",
    "",
    rowsOf([f.first.session]),
    ...counted([f.first.session]),
    "",
    "### Run #" + f.run.number,
    "",
    "Its pictures: remote-run-dark.png, remote-run-message-dark.png, remote-run-applied-dark.png. The Run's own events:",
    "",
    table(
      ["Event", "UTC", "Kind"],
      f.run.events.map((event) => ["#" + event.seq, clock(event.at), event.kind]),
    ),
    "",
    "Its agents' sessions:",
    "",
    rowsOf(f.run.sessions),
    ...counted(f.run.sessions),
  ];
}

export function render({
  facts: f,
  failures,
  desktopEnd,
  real,
  model,
  started,
  ended,
  command,
  laptop,
  desktop,
  frames,
  hide: names,
}) {
  const e = f.events;
  const c = f.cut;
  const reader = (label, r, against) => [
    label,
    r.received,
    r.events,
    r.updates,
    against ? against.missing.length : "",
    against ? against.unknown.length : "",
    r.twice,
    r.disorder,
    r.last,
  ];
  const load = (samples, from, to) => {
    const seen = loadBetween(samples, from, to);
    return seen ? seen.mean + "%, highest " + seen.highest + "%" : "not sampled";
  };
  const timeRow = ({ what, from, to }) => [
    what,
    s(to - from),
    load(desktopEnd.load.samples, from + f.clockAhead, to + f.clockAhead),
    load(laptop.load.samples, from, to),
  ];
  const settingsRows = (where, { before, after }) =>
    Object.keys(before).map((name) => [
      where,
      name,
      short(before[name]),
      short(after[name]),
      yes(before[name] === after[name]),
    ]);
  const changed = ({ before, after }) =>
    Object.keys(before).filter((name) => before[name] !== after[name]);
  const changedHere = changed(laptop.settings);
  const changedThere = changed(desktopEnd.settings);
  const text = [
    "# The laptop and the real desktop, with the link cut for " + Math.round(c.cutMs / 1000) + " s",
    "",
    "Evidence for B06 (docs/extension.md section 0, section 15), written by " +
      "`" +
      command +
      "`" +
      ".",
    "",
    ...(failures.length > 0
      ? ["**This run FAILED:**", "", ...failures.map((x) => "- " + x), ""]
      : []),
    "- Date: " + time(started) + " to " + time(ended) + " (" + s(ended - started) + ")",
    "- Agents on the desktop: " +
      (real
        ? "the installed agents with their own logins (--real), every session Claude Code on " +
          model
        : "the stand-ins of section 7.9 (lemon-host stand-in-agent), LEMON_EXTERNAL_PROVIDERS=off; no model was called"),
    "- On the laptop no agent ran: its LEMON has a temporary home and is only the window to the desktop.",
    "- Both VS Codes, their user data, extensions, LEMON roots and repositories were temporary; each LEMON is the packed VSIX of its platform. The driver of each window is a second extension there; it adds nothing to the screen.",
    "- What a person presses (commands of the palette, the pairing boxes and dialogs, rows, Approve, Deny, Send, Start, Apply) was pressed in the two windows through the DevTools protocol; what a person would only look up (files, the journal of the desktop) was read on the desktop by its own driver.",
    "",
    "## Versions",
    "",
    table(
      ["", "Laptop", "Desktop"],
      [
        ["System", f.laptop.system, f.desktop.system],
        ["VS Code", f.laptop.vscode, f.desktop.vscode],
        [
          "LEMON",
          f.laptop.lemon + " (" + laptop.vsix + ")",
          f.desktop.lemon + " (" + desktop.vsix + ")",
        ],
        ["claude --version", laptop.agents.claude, f.desktop.agents.claude],
        ["codex --version", laptop.agents.codex, f.desktop.agents.codex],
      ],
    ),
    "",
    "## What was done and seen",
    "",
    "1. **Paired** as a person does: LEMON: Pair with desktop… on the laptop, its code pasted into LEMON: Accept a Laptop… on the desktop, the desktop's code pasted back. Connected " +
      s(f.pairing.connectedMs) +
      " after the second code, " +
      s(f.pairing.tookMs) +
      " after the first command, over the tailnet address of each computer; the host is named `" +
      f.pairing.host +
      "`. Each computer shows the other's own fingerprint: " +
      yes(f.pairing.laptopSeenAsItself && f.pairing.desktopSeenAsItself) +
      ".",
    "2. **Watched** session #" +
      f.first.session +
      " (Claude Code), started in the desktop's own window, not from the laptop. " +
      (f.first.listedMs < 1000
        ? "It was in the laptop's list as soon as the link was up"
        : "It was in the laptop's list " + s(f.first.listedMs) + " after the link was up") +
      " (remote-connected-*.png).",
    "3. **Approved** `" +
      f.approved.command +
      "` from the laptop: decided on the desktop within " +
      s(f.approved.tookMs) +
      ", and it ran there (marks/approved.txt holds “" +
      f.approved.left +
      "”; remote-approved-dark.png).",
    "4. **Denied** `" +
      f.denied.command +
      "` from the laptop, within " +
      s(f.denied.tookMs) +
      ". It had no effect: marks/denied.txt does not exist on the desktop, neither right after the answer nor after the session's turn: " +
      yes(!f.denied.left && !f.checkedDenied) +
      ".",
    "5. **Sent a message** to that session during " +
      f.message.during +
      ". It is event #" +
      f.message.event +
      " of the desktop's journal after " +
      s(f.message.journalMs) +
      ", and the agent did what it asks: " +
      f.message.file +
      " on the desktop holds the word of the message: " +
      yes(f.message.holds) +
      (f.message.readByStandIn === null
        ? ""
        : "; the stand-in read the message on its own input: " + yes(f.message.readByStandIn)) +
      " (remote-message-dark.png)." +
      (f.followed.length === 0
        ? ""
        : " Follow files opened the desktop's files beside the window as they were written (" +
          f.followed.join(", ") +
          " at the frames); they were closed for the frames.") +
      " Before the cut Follow files was switched off for this session.",
    "6. **A Run on the desktop** from the New Run form on the laptop: Run #" +
      f.run.number +
      " with " +
      f.run.agents.join(" and ") +
      ", watched in its tab (remote-run-dark.png), merged and verified on the desktop after " +
      s(f.run.verifiedMs) +
      " (`" +
      f.run.verification +
      "`). Approve and apply, then Apply to " +
      f.run.branch +
      "…, asked “" +
      f.run.asked +
      "” and said “" +
      f.run.said +
      "”.",
    "   - **Sent a message** to an agent of the Run, session #" +
      f.run.message.session +
      ", during " +
      f.run.message.during +
      ". It is event #" +
      f.run.message.event +
      " of the desktop's journal after " +
      s(f.run.message.journalMs) +
      ", and the agent did what it asks: " +
      f.run.message.file +
      ", applied with the Run, holds the word of the message: " +
      yes(f.run.message.holds) +
      (f.run.message.readByStandIn === null
        ? ""
        : "; the stand-in read the message on its own input: " + yes(f.run.message.readByStandIn)) +
      " (remote-run-message-dark.png).",
    "7. **Approve pressed a second time** (LEMON: Approve Run): “" +
      f.run.again +
      "” The Run has " +
      f.run.approvedEvents +
      " run.approved event; the second press wrote no file (same hashes and same write times): " +
      yes(f.run.sameAfterSecond) +
      " (remote-run-applied-dark.png).",
    "8. **New task on desktop** from the laptop's composer: session #" +
      f.second.session +
      " (" +
      f.second.tool +
      ") started on the desktop within " +
      s(f.second.startedMs) +
      ". Its request waited through the cut and was approved from the laptop afterwards, within " +
      s(f.second.answered.tookMs) +
      "; the command then ran on the desktop (“" +
      f.second.left +
      "”).",
    "9. **Unpaired** with LEMON: Unpair desktop on the laptop and LEMON: Remove a Paired Laptop… on the desktop. No pairing is left on the laptop: " +
      yes(f.unpaired.laptop) +
      ", on the desktop: " +
      yes(f.unpaired.desktop) +
      ".",
    ...(f.unplanned.length > 0
      ? [
          "",
          "Requests nobody planned, denied from the laptop: " +
            f.unplanned.map((x) => "`" + x + "`").join(", ") +
            ".",
        ]
      : []),
    "",
    "The files of the Run on the desktop:",
    "",
    table(
      ["File", "sha256 before", "after Apply", "after the second Approve"],
      Object.entries(f.run.hashes).map(([file, h]) => [file, ...h.map(short)]),
    ),
    "",
    "## The cut",
    "",
    "Steps 1 to 7 and the start in step 8 ran over LEMON's own listener on the laptop's tailnet address. For the cut, a small TCP forwarder of the test took that address and port on the laptop and passed the bytes on to the same `lemon-host client` on 127.0.0.1 (the laptop's temporary profile named it), without reading them: the channel stays encrypted from host to host. Closing the forwarder cuts the link; no network setting was touched. The change of road is a short drop of its own" +
      (c.roadMarker
        ? ": the frames of the cut show it as a first marker, “" + c.roadMarker + "”."
        : ", before the cut."),
    "",
    table(
      ["What", "Seen"],
      [
        [
          "The window said Reconnecting",
          s(c.seenLostMs) + " after the cut (remote-reconnecting-*.png)",
        ],
        [
          "Meanwhile off on the laptop",
          "Approve " +
            yes(c.off.approve) +
            ", Deny " +
            yes(c.off.deny) +
            ", Send " +
            yes(c.off.send),
        ],
        ["The link stayed cut", s(c.cutMs)],
        [
          "The desktop went on",
          "its session had written " +
            c.filesDuring
              .map((x) => x.files + " files after " + Math.round(x.afterMs / 1000) + " s")
              .join(", ") +
            (c.moreWork > 0
              ? "; it was given " + c.moreWork + " more part(s) of the work in the desktop's window"
              : ""),
        ],
        [
          "Back by itself",
          s(c.returnedMs) + " after the link was possible again; Retry now was not pressed",
        ],
        ["The marker (remote-back-dark.png)", "“" + c.marker + "”"],
      ],
    ),
    "",
    "## The times, with the load of both computers",
    "",
    "The load is the CPU time of the whole computer, every program on it included, of " +
      desktopEnd.load.processors +
      " logical processors on the desktop and " +
      laptop.load.processors +
      " on the laptop, sampled every 2 s. Approve, Deny and the message end at the desktop's own stamp (its clock was " +
      s(Math.abs(f.clockAhead)) +
      (f.clockAhead < 0 ? " behind" : " ahead of") +
      " the laptop's, known to within " +
      s(f.clockWithin) +
      "). The Run and New task on desktop end when the test saw them, and hold up to a few seconds of its own look.",
    "",
    table(
      ["What", "Took", "Desktop's CPU meanwhile", "Laptop's CPU meanwhile"],
      [...f.spans, { what: "The whole scenario", from: f.started, to: f.ended }].map(timeRow),
    ),
    "",
    "## The events of both computers, by ID",
    "",
    "Read after every session had ended and the desktop's journal rested, with `lemon events --json` on the desktop and `lemon events --host desktop --json` on the laptop. The third row is what the laptop's window itself had applied since the pairing, in the order it applied it, through the cut. An event the host fills in later comes again with the same ID and a higher number; that is an update, not a second event.",
    "",
    table(
      [
        "Reader",
        "Received",
        "Events (IDs)",
        "Updates",
        "Missing",
        "Unknown to the desktop",
        "Twice",
        "Out of order",
        "Last number",
      ],
      [
        reader("Desktop: lemon events --json", e.desktop, null),
        reader("Laptop: lemon events --host desktop --json", e.laptop, e.laptopAgainstDesktop),
        reader("Laptop: its window", e.window, e.windowAgainstDesktop),
      ],
    ),
    "",
    "- The same events with the same IDs, none missing, none twice, in order: command " +
      yes(e.laptopAgainstDesktop.same) +
      ", window " +
      yes(e.windowAgainstDesktop.same) +
      " (IDs " +
      e.ids.join(" to ") +
      ").",
    "- While the link was cut the desktop recorded " +
      e.duringCut.events +
      " events; the laptop's window has " +
      e.duringCut.inWindow +
      " of them." +
      (c.markerSays > e.duringCut.events
        ? " The marker counts " +
          c.markerSays +
          ": the others are what the desktop recorded until the window had caught up."
        : ""),
    "- `lemon events --check` on the desktop: `" + e.checkThere + "`",
    "- `lemon events --host desktop --check` on the laptop: `" + e.checkHere + "`",
    ...(f.windowLinkDuringCli.length > 0
      ? [
          "- The laptop has one channel to the desktop: while one of the two commands used it, the window's own link was away and came back by itself (" +
            f.windowLinkDuringCli.join(", ") +
            "). The second command was started after the window was connected again. LEMON up to commit 226103f refuses one that is started while the window waits for the desktop (“The listen address is not on this computer, or the port is in use”); that is fixed after it.",
        ]
      : []),
    "",
    ...journalSection(f),
    "",
    "## Left behind",
    "",
    "- Desktop: processes of the run left " +
      desktopEnd.stillRunning.length +
      ", its temporary folder removed: " +
      yes(desktopEnd.removed) +
      ".",
    ...(desktopEnd.own
      ? [
          "- What the installed Claude Code had written down about the run's own sessions on the desktop is removed: the transcripts of " +
            desktopEnd.own.sessions +
            " sessions, and " +
            desktopEnd.own.projects +
            " project entries of .claude.json. Every live session of the account writes that file, so it is not put back; only these entries were taken out. It still names the run's folder: " +
            (desktopEnd.own.left ? "YES" : "no") +
            ".",
        ]
      : []),
    "- Laptop: every process of the run ended and its temporary folder is removed after this file is written; the command fails when one is left.",
    "- The agents' settings of the person, before and after (sha256):",
    "",
    table(
      ["Computer", "File", "Before", "After", "Same"],
      [...settingsRows("Laptop", laptop.settings), ...settingsRows("Desktop", desktopEnd.settings)],
    ),
    ...(changedHere.length + changedThere.length > 0
      ? [
          "",
          "Written by something else while the run went on: " +
            [
              ...changedHere.map((name) => name + " on the laptop"),
              ...changedThere.map((name) => name + " on the desktop"),
            ].join(", ") +
            ". The run's folder is named in none of these files (the command fails when it is), no Connect was pressed in either window" +
            (changedHere.length > 0
              ? ", and what the run started on the laptop has a home folder of its own"
              : "") +
            ".",
        ]
      : []),
    "",
    "## Commands",
    "",
    "```text",
    "laptop$  " + command,
    "laptop$  lemon events --host desktop --workspace <the desktop's repository> --json",
    "laptop$  lemon events --host desktop --workspace <the desktop's repository> --check",
    "desktop> lemon events --workspace <its repository> --json",
    "desktop> lemon events --workspace <its repository> --check",
    "```",
    "",
    "## Frames",
    "",
    ...frames.sort().flatMap((name) => {
      const base = name.replace(/-(dark|light|hc)\.png$/, "");
      return [
        "![" +
          (CAPTIONS[base] ?? base) +
          " (" +
          /-(dark|light|hc)\.png$/.exec(name)[1] +
          ")](" +
          name +
          ")",
        "",
      ];
    }),
  ].join("\n");
  return hide(text.trimEnd() + "\n", names);
}
