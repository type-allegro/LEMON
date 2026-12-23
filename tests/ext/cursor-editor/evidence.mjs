// B23/cursor.md: what a run of tests/ext/cursor-editor.mjs did and saw.
import { mkdirSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname } from "node:path";
import { block, commandBlock, seconds, table, vsixLine } from "../install-evidence/editor.mjs";
import { shown } from "./profile.mjs";
import { PROMPT } from "./run.mjs";

const hash = (sha) => (sha ? "`" + sha + "`" : "no file");

/** Changed paths, counted by the folder they are in. */
function byFolder(changes) {
  const groups = new Map();
  for (const { path, what } of changes) {
    const parts = shown(path).split("/");
    const at = parts.slice(0, parts[1] === ".cursor" ? 3 : 6).join("/");
    const key = parts.length > at.split("/").length ? at + "/" : at;
    const group = groups.get(key) ?? { added: 0, changed: 0, removed: 0 };
    group[what] += 1;
    groups.set(key, group);
  }
  return [...groups].map(([at, g]) => [
    "`" + at + "`",
    Object.entries(g)
      .filter(([, n]) => n > 0)
      .map(([what, n]) => n + " " + what)
      .join(", "),
  ]);
}

function recorded({ detail, blame, diff, hooks, seenMs, chatMs, newFiles }, scrub) {
  const { session, events, steps } = detail;
  return [
    "## The chat and what LEMON recorded",
    "",
    "One instruction was typed into Cursor's own agent (model `" +
      session.model +
      "`, the one chosen in the person's Cursor):",
    "",
    "> " + PROMPT,
    "",
    "LEMON listed the session " +
      seconds(seenMs) +
      " after it was sent; the chat ended after " +
      seconds(chatMs) +
      ". `cursor-session.json` holds the session as the journal gives it.",
    "",
    table(
      ["Time", "Kind", "What LEMON shows"],
      events.map((e) => [seconds(e.at - session.started), e.detail.kind, scrub(e.summary)]),
    ),
    "",
    "Steps:",
    "",
    table(
      ["Kind", "From", "Text"],
      steps.map((s) => [s.kind, s.source, scrub(s.text)]),
    ),
    "",
    "The change on disk, and whom LEMON credits each new line to:",
    "",
    block(diff, "diff"),
    "",
    table(
      ["Line", "Text", "Actor", "Session", "Confidence"],
      blame.map((b) => [
        b.line,
        "`" + b.text.trim() + "`",
        b.actor,
        b.session,
        b.confidence ? b.confidence.level + ": " + b.confidence.reason.text : "",
      ]),
    ),
    "",
    "Files in the repository after the chat that were not in it before the run: " +
      (newFiles.map((f) => "`" + f + "`").join(", ") || "none") +
      ".",
    "",
    "LEMON's handlers that Cursor ran during the chat, from Cursor's own log: " +
      Object.entries(hooks)
        .map(([step, n]) => "`" + step + "` " + n)
        .join(", ") +
      ".",
    "",
  ];
}

/** B17/cursor-interactive.md: the counts the hooks of the chat's turn carried beside LEMON's. */
export function writeTokens(file, { vsix, facts, ok }) {
  const { session } = facts.detail;
  const u = session.usage;
  const of = (step) => facts.tokens[step] ?? {};
  const count = (n) => n ?? "not there";
  const text = [
    "# What Cursor's hooks say of the tokens of an interactive turn",
    "",
    "Evidence for B17 (docs/extension.md section 17.2). Date: " +
      new Date(facts.began).toISOString() +
      ". Written by `node tests/ext/cursor-editor.mjs --real`; result of the run: " +
      (ok ? "every check holds" : "A CHECK FAILED") +
      ". The whole run is in [B23/cursor.md](../B23/cursor.md); `cursor-agent -p`, whose hooks carry no tokens, is in [cursor.md](cursor.md).",
    "",
    "- VSIX: " + vsixLine(vsix),
    "- Cursor " + (facts.cursor ?? "?"),
    "- One instruction typed into Cursor's own agent (model `" + session.model + "`):",
    "",
    "> " + PROMPT,
    "",
    "The counts of the payloads are from Cursor's own log of its hooks; nothing else was taken from it.",
    "",
    table(
      ["Tokens", "`afterAgentResponse`", "`stop`", "Session #" + session.id + " in LEMON"],
      [
        [
          "Input, the cached ones included (`input_tokens`)",
          count(of("afterAgentResponse").input_tokens),
          count(of("stop").input_tokens),
          "",
        ],
        ["Input without the cached ones", "", "", u.input],
        [
          "Output (`output_tokens`)",
          count(of("afterAgentResponse").output_tokens),
          count(of("stop").output_tokens),
          u.output,
        ],
        [
          "Cache read (`cache_read_tokens`)",
          count(of("afterAgentResponse").cache_read_tokens),
          count(of("stop").cache_read_tokens),
          u.cacheRead,
        ],
        [
          "Cache write (`cache_write_tokens`)",
          count(of("afterAgentResponse").cache_write_tokens),
          count(of("stop").cache_write_tokens),
          u.cacheWrite,
        ],
      ],
    ),
    "",
    "Both hooks tell the same turn: LEMON counts it once. Billing: " +
      u.billing +
      " (a Cursor plan), so the window shows no price per token.",
    "",
    "![The tokens of the turn in LEMON's window](cursor-interactive.png)",
    "",
  ].join("\n");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text.trimEnd() + "\n");
}

export function writeEvidence(file, { vsix, facts, checks, frames, commands, ok, scrub }) {
  const { restore } = facts;
  const text = [
    "# B23: LEMON in Cursor",
    "",
    "Contract: docs/extension.md section 20.1 and EX10 of section 27.2. Date: " +
      new Date(facts.began).toISOString() +
      ". Written by `node tests/ext/cursor-editor.mjs" +
      (facts.real ? " --real" : "") +
      "`; result: " +
      (ok ? "every check holds" : "A CHECK FAILED") +
      ".",
    "",
    "- VSIX: " + vsixLine(vsix),
    "- Cursor " +
      (facts.cursor ?? "?") +
      (facts.about ? " (VS Code " + facts.about.vscode + ")" : "") +
      "; linux " +
      process.arch +
      ", kernel " +
      release(),
    facts.real
      ? "- One real chat in Cursor's own agent, with the person's sign-in."
      : "- Without `--real`: no chat was started and no model was called.",
    "",
    "Cursor ran on a display of its own with the person's profile (the sign-in lives there), a temporary extensions folder and a temporary LEMON folder. Its release build refuses a DevTools port, so the frames are pictures of the display (X11), the instruction is typed as keys, and commands are run through a small helper extension in the temporary extensions folder.",
    "",
    "## Checks",
    "",
    table(["Check", "Holds", "Seen"], checks),
    "",
    "**EX10.** `workbench.action.moveEditorToNewWindow` is " +
      (facts.moveToNewWindow ? "present" : "ABSENT") +
      " in this Cursor, so " +
      (facts.moveToNewWindow
        ? '"Open in New Window" works as in VS Code (section 6.1).'
        : 'the context key hides "Open in New Window" (section 6.1).'),
    "",
    ...(facts.detail && facts.blame ? recorded(facts, scrub) : []),
    "## Frames",
    "",
    ...frames.flatMap(([name, what, f]) => [
      "- " + what + " (" + f.width + " x " + f.height + ")",
      "",
      "  ![" + what + "](" + name + ")",
      "",
    ]),
    "## Connect and Disconnect",
    "",
    ...(facts.hashes
      ? [
          "SHA-256 of every file Connect writes:",
          "",
          table(
            ["File", "Before Connect", "Connected", "After Disconnect"],
            facts.hashes.map((h) => [
              "`" + h.path + "`",
              hash(h.before),
              hash(h.connected),
              hash(h.after),
            ]),
          ),
        ]
      : ["The run did not get to Disconnect."]),
    "",
    "## The person's profile",
    "",
    "What changed below `~/.cursor` and `~/.config/Cursor/User` while the run had the profile, Cursor's own upkeep at a start included:",
    "",
    table(["Where", "Files"], byFolder(restore.during)),
    "",
    "Written back or removed at the end. The settings, SHA-256 before and after the run:",
    "",
    table(
      ["File", "Before", "After"],
      facts.settings.map((s) => ["`" + s.path + "`", hash(s.before), hash(s.after)]),
    ),
    "",
    restore.after.length === 0
      ? "Nothing else differs from before the run."
      : "What still differs is Cursor's own state, which the run neither reads nor writes: the state database and the files that go with it, where Cursor keeps the chat and LEMON's first-run mark.",
    "",
    ...(restore.after.length === 0 ? [] : [table(["Where", "Files"], byFolder(restore.after)), ""]),
    "The run quit Cursor itself (" + facts.quit + ").",
    "",
    "## Commands",
    "",
    "`<ws>`, `<extensions>`, `<lemon>` and `<run>` are the run's temporary folders; `~` is the person's home folder.",
    "",
    commandBlock(commands),
    "",
  ].join("\n");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text.trimEnd() + "\n");
}
