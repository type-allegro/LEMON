"use strict";
// The command a change names (docs/extension.md sections 13 and 18, By command) for the B12 and B19
// checks of the claude scenario. A change LEMON saw after a command carries detail.via, the id of the
// command event it is stored "by" (a revert's change names its revert event, which is no command, and
// is left out unless its confidence says By command). The command that wrote the file is the last command of the same
// session, before the change, that ran (not declined) and names the file's path, else a folder above it; a declined command
// wrote nothing, and a command that started after the writer did not make the change. Plain
// functions without vscode, so tests/ext/evidence/vias.test.mjs can run them.

/**
 * Whether a command's text names the path as a whole path: alone, quoted, after > or ./, not a longer
 * path. With `roots`, the folders the sessions work in, also the path from the root of the disk.
 */
function names(command, rel, roots = []) {
  const text = String(command ?? "");
  if (!rel) return false;
  for (const path of [rel, ...roots.map((root) => `${root}/${rel}`)]) {
    for (let at = text.indexOf(path); at >= 0; at = text.indexOf(path, at + 1)) {
      const before = text.slice(0, at).replace(/\.\/$/, "");
      const after = text.slice(at + path.length);
      if (/(^|[\s'"`>=(])$/.test(before) && /^($|[\s'"`;|&)<>])/.test(after)) return true;
    }
  }
  return false;
}

/** Whether a command's text names a folder above the path (`rm -r data/receipts`). */
function namesFolder(command, rel, roots = []) {
  const parts = String(rel ?? "").split("/");
  for (let n = parts.length - 1; n > 0; n -= 1) {
    const folder = parts.slice(0, n).join("/");
    if (names(command, folder, roots) || names(command, `${folder}/`, roots)) return true;
  }
  return false;
}

/** A command on one line, for a table cell. */
function oneLine(command) {
  return String(command ?? "").replace(/\n/g, " ⏎ ");
}

/**
 * Every change of the events stored by a command (a via that names a command event, or the By command
 * confidence), the command it names and the command that wrote the file. Each row: { change, session, path, via, writer, ok, why }; via and writer are command events
 * (or null), ok is true, false, or null when no command that ran names the path (it cannot be told).
 */
function vias(events, roots = []) {
  const byId = new Map(events.map((e) => [e.id, e]));
  const commands = events.filter((e) => e.detail?.kind === "command");
  const rows = [];
  const problems = [];
  const changes = events
    .filter(
      (e) =>
        e.detail?.kind === "edit" &&
        typeof e.detail.via === "number" &&
        (byId.get(e.detail.via)?.detail?.kind === "command" || e.confidence?.level === "command"),
    )
    .sort((a, b) => a.id - b.id);
  for (const change of changes) {
    const rel = change.detail.path;
    const named = byId.get(change.detail.via) ?? null;
    const via = named && named.detail?.kind === "command" ? named : null;
    const ran = commands
      .filter((c) => c.session === change.session && c.id < change.id && c.detail.declined !== true)
      .sort((a, b) => a.id - b.id);
    const writer =
      ran.findLast((c) => names(c.detail.command, rel, roots)) ??
      ran.findLast((c) => namesFolder(c.detail.command, rel, roots)) ??
      null;
    const label = `#${change.id} "${change.summary}" (session #${change.session})`;
    let ok = null;
    let reason = "";
    let why = "";
    if (!via) {
      ok = false;
      reason = named ? `a ${named.detail?.kind} event, not a command` : "no event of the journal";
      why = named
        ? `names #${named.id}, a ${named.detail?.kind} event, not a command`
        : `names #${change.detail.via}, which is no event of the journal`;
    } else if (writer && via.id === writer.id) {
      ok = true;
      reason = "the command that wrote the file";
      why = reason;
    } else if (writer) {
      ok = false;
      const what = [
        via.detail.declined === true ? "declined, so it wrote nothing" : null,
        via.session !== change.session ? `a command of session #${via.session}` : null,
        via.at > writer.at || (via.at === writer.at && via.id > writer.id)
          ? "started after the command that wrote the file"
          : null,
        via.detail.declined !== true &&
        !names(via.detail.command, rel, roots) &&
        !namesFolder(via.detail.command, rel, roots)
          ? `does not name ${rel}`
          : null,
      ].filter(Boolean);
      reason = what.join("; ") || "not the last command that wrote the file";
      why = `names #${via.id} \`${oneLine(via.detail.command)}\` (${reason}), but #${writer.id} \`${oneLine(writer.detail.command)}\` wrote ${rel}`;
    } else if (via.detail.declined === true) {
      ok = false;
      reason = "declined, so it wrote nothing";
      why = `names the declined #${via.id} \`${oneLine(via.detail.command)}\`, which wrote nothing, and no command that ran before it names ${rel}`;
    } else {
      reason = `no command that ran before the change names ${rel}`;
      why = `no command of the session that ran before the change names ${rel}, so the writer cannot be told`;
    }
    rows.push({ change, session: change.session, path: rel, via, writer, ok, reason, why });
    if (ok === false) problems.push(`${label} ${why}`);
  }
  return { rows, problems };
}

module.exports = { names, namesFolder, oneLine, vias };
