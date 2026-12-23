// The host's own sentences and titles that carry no code (docs/extension.md section 6.4). The host
// stores most events with an English summary alone, which its logs and the CLI use; the window says
// it again in the person's language, the names and the quoted words as the host wrote them. Only a
// sentence in the host's own form is said again: one that an agent, a person or a tool that sends
// its events wrote (section 21.1) stays as it is.
import type { Episode, JournalEvent } from "../../src/shared/journal";
import { plainLine } from "../../src/window/plainLine";
import { t } from "../l10n";

/** What a summary says after the host's own words, null when it does not open with them. */
const after = (summary: string, words: string) =>
  summary.startsWith(words) ? summary.slice(words.length) : null;

/**
 * `Read a.ts`, and the searches: for a pattern, or for files by one, in the project or a folder; one
 * that names neither is `Used Grep`.
 */
function readWords(summary: string, paths: readonly string[]): string | null {
  if (paths.length > 1 && summary === `Read ${paths.length} files`)
    return t("session.event.reads", { count: paths.length });
  const path = after(summary, "Read ");
  if (path !== null) return t("session.event.read", { path });
  const name = after(summary, "Used ");
  if (name !== null) return t("session.event.used", { name });
  for (const [words, key] of [
    ["Searched files for ", "session.event.searchFiles"],
    ["Searched for ", "session.event.search"],
  ] as const) {
    const pattern = after(summary, words);
    if (pattern === null) continue;
    const [folder] = paths;
    const end = folder === "." ? " in the project" : ` in ${folder}`;
    // The host cuts a long sentence: without its end the pattern is all there is to say.
    if (folder === undefined || !pattern.endsWith(end)) return t(key, { pattern });
    const args = { pattern: pattern.slice(0, -end.length), path: folder };
    return t(`${key}${folder === "." ? "Project" : "In"}`, args);
  }
  return null;
}

/** An event's sentence in the person's language, null when the host's summary is not its own form. */
export function hostWords({ detail, summary }: JournalEvent): string | null {
  switch (detail.kind) {
    case "session": {
      if (summary === "Agent stopped") return t("session.event.agentStopped");
      const reason = after(summary, "Agent stopped: ");
      if (reason !== null) return t("session.event.agentStoppedReason", { reason });
      return /^Session [a-z]+$/.test(summary) ? t(`session.event.session.${detail.phase}`) : null;
    }
    case "read":
      return readWords(summary, detail.paths);
    case "tool": {
      const name = after(summary, "Used ");
      if (name !== null) return t("session.event.used", { name });
      const error = after(summary, `${detail.name} failed: `);
      return error === null ? null : t("session.event.toolFailed", { name: detail.name, error });
    }
    case "model": {
      const model = after(summary, "Model: ");
      return model === null ? null : t("session.event.model", { model });
    }
    case "subagent": {
      // The end says how it ended when it did not complete (section 9.2).
      const [, said, text] =
        /^(Started a subagent|Finished a subagent|A subagent failed|A subagent was stopped): (.*)$/su.exec(
          summary,
        ) ?? [];
      return said && text !== undefined ? t(SUBAGENT[said]!, { text }) : null;
    }
    case "decision": {
      const [, verb, key] =
        /^(Assumed|Decided|Confirmed|Replaced|Retired): (.*)$/.exec(summary) ?? [];
      return verb && key ? t(`session.event.decision.${verb.toLowerCase()}`, { key }) : null;
    }
    case "commit": {
      const [, word, sha = "", rest = ""] =
        /^(Committed|Commit) ([0-9a-f]+)(?:: | while )(.*)$/.exec(summary) ?? [];
      if (word === "Committed") return t("session.event.commit", { sha, subject: rest });
      const { during: command = "" } = detail;
      const subject = command && after(rest, `${command} ran: `);
      return subject ? t("session.event.commitDuring", { sha, command, subject }) : null;
    }
    case "telemetry": {
      const name = after(summary, "Telemetry: ");
      return name === null ? null : t("session.event.telemetry", { name });
    }
    default:
      return null;
  }
}

/** What the host's sentence of a sub-agent's start or end begins with, and the window's own. */
const SUBAGENT: Record<string, string> = {
  "Started a subagent": "session.event.subagentStarted",
  "Finished a subagent": "session.event.subagentDone",
  "A subagent failed": "session.event.subagentFailed",
  "A subagent was stopped": "session.event.subagentStopped",
};

/** `#14`, or the edits of no episode. */
const source = (of: string) => (of === "this change" ? t("session.event.thisChange") : of);

/** `3 episodes`: a sentence with two numbers gives each its own words. */
const episodesOf = (count: string) => t("session.event.target.episodes", { count: Number(count) });

/** What a revert undid (`host/src/revert/preview.rs` Titles), as its sentence names it. */
export function revertTarget(target: string): string {
  for (const [form, key] of [
    [/^session (?<title>.*)$/s, "session.event.target.session"],
    [/^episode (?<of>#\d+|this change)$/, "session.event.target.episode"],
    [/^Run #(?<number>\d+)$/, "session.event.target.run"],
    [/^edit in (?<path>.*) \((?<of>#\d+|this change)\)$/s, "session.event.target.edit"],
    [/^(?<count>\d+) files? from (?<of>#\d+|this change)$/, "session.event.target.files"],
    [/^(?<count>\d+) files? from (?<episodes>\d+) episodes$/, "session.event.target.filesOf"],
    [/^edits in (?<path>.*) from (?<episodes>\d+) episodes$/s, "session.event.target.editsOf"],
    [/^(?<path>.*) from (?<of>#\d+|this change)$/s, "session.event.target.file"],
  ] as const) {
    const said = form.exec(target)?.groups;
    if (!said) continue;
    const args: Record<string, string | number> = { ...said };
    if (said.of) args.of = source(said.of);
    if (said.title) args.title = plainLine(said.title) || said.title;
    if (said.count) args.count = Number(said.count);
    if (said.episodes) args.episodes = episodesOf(said.episodes);
    return t(key, args);
  }
  return target;
}

/**
 * The title of a session or an episode in plain words. The person's and Git's have one of the
 * host's own (`Your edits`, `Your decisions`, `Commits`, `Revert #14`, `Revert 5 files from 3
 * episodes`), and so has an agent's session before its first prompt (`Session 1a2b3c4d`) and one
 * known by its telemetry alone: said in the person's language.
 */
export function titleWords({ actor, title }: Pick<Episode, "actor" | "title">): string {
  const plain = plainLine(title) || title;
  const [, id, service] = /^(?:Session ([0-9a-f]{8})|Telemetry from (\S+))$/.exec(title) ?? [];
  if (id) return t("session.title.unnamed", { id });
  if (service) return t("session.title.telemetry", { name: service });
  if (actor !== "person" && actor !== "git") return plain;
  if (title === "Your edits") return t("session.title.edits");
  if (title === "Your decisions") return t("session.title.decisions");
  if (title === "Commits") return t("session.title.commits");
  const session = after(title, "Revert session: ");
  if (session !== null) return t("revert.title.session", { title: plainLine(session) || session });
  const [, files, path, several] =
    /^Revert (?:(\d+) files?|edits in (.*)) from (\d+) episodes$/s.exec(title) ?? [];
  if (several) {
    const episodes = episodesOf(several);
    return files
      ? t("session.title.revertFiles", { count: Number(files), episodes })
      : t("session.title.revertEdits", { path: path!, episodes });
  }
  const [, run, of] = /^Revert (?:Run #(\d+)|(#\d+|this change))$/.exec(title) ?? [];
  if (run) return t("session.title.revertRun", { number: run });
  return of ? t("session.title.revert", { of: source(of) }) : plain;
}

/**
 * WHY of what the person did themselves (sections 6.4 and 12.8), for the session window and the map:
 * the files they saved in VS Code, or what they reverted, whose files LEMON wrote and nobody saved.
 */
export function personDid(did: "saved" | "reverted", [first, ...more]: readonly string[]): string {
  if (did === "saved" && first === undefined) return t("session.event.personSavedHere");
  const words = { path: first ?? "", count: more.length };
  if (more.length > 0)
    return t(`session.event.${did === "saved" ? "personSavedMore" : "personRevertedMore"}`, words);
  return did === "saved"
    ? t("session.event.personSaved", words)
    : t("session.event.personReverted", { target: words.path });
}

/** Whether an episode is that of a revert, by the title the host gives it (section 13.5). */
export const ofRevert = ({ actor, title }: Pick<Episode, "actor" | "title">) =>
  actor === "person" && /^Revert (?:session: .*|Run #\d+|#\d+|this change)$/s.test(title);
