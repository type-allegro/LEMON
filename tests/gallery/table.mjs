// The table of a run: `index.json` with a line for each picture, `index.md` with a line for each
// state. What nobody gave a reason for stands first.
const percent = (share) => `${(share * 100).toFixed(2)}%`;
/** So much more than the reason was written for is another difference. */
const GROWN = 0.002;

/** The reason that is known for a state, unless it differs by more than when it was written. */
function reasonOf(reasons, name, share) {
  const known = reasons[name];
  return known && share <= known.share + GROWN ? known.why : null;
}

/**
 * `states`: what was asked for, `pictures`: what was taken, `failures`: what was not reached and why.
 * A picture that is missing without a word is one of these too.
 */
export function tableOf({ states, languages, themes, pictures, failures }, reasons) {
  const rows = states.map(({ name, draft, host, how }) => {
    const all = pictures.filter((picture) => picture.name === name);
    const own = all.filter(({ size }) => size === undefined);
    const others = all.filter(({ size }) => size !== undefined);
    const share = Math.max(0, ...own.map((picture) => picture.share));
    const steps = how ?? own.find(({ steps }) => steps?.length > 0)?.steps ?? [];
    return {
      name,
      draft,
      host,
      how: steps,
      share,
      reason: reasonOf(reasons, name, share),
      own,
      others,
    };
  });
  const missing = rows.flatMap(({ name, own }) => {
    const told = failures.filter((failure) => failure.name === name);
    if (told.length > 0) return told;
    const lacks = languages.flatMap((language) =>
      themes
        .filter((theme) => !own.some((one) => one.language === language && one.theme === theme))
        .map((theme) => `${language} ${theme}`),
    );
    return lacks.length > 0 ? [{ name, message: `No picture: ${lacks.join(", ")}` }] : [];
  });
  rows.sort((a, b) => Number(a.reason !== null) - Number(b.reason !== null) || b.share - a.share);
  return { rows, missing };
}

/** What was measured in the pictures of a row: one line for each thing, with where it was seen. */
export function findingsOf({ name, own, others }) {
  const seen = new Map();
  for (const { language, theme, size = "wide", found = [] } of [...own, ...others])
    for (const { kind, what, detail } of found) {
      const key = `${kind} ${what}`;
      const one = seen.get(key) ?? { state: name, kind, what, detail, where: [] };
      one.where.push(`${size} ${language} ${theme}`);
      seen.set(key, one);
    }
  return [...seen.values()];
}

const cell = (text) => text.replaceAll("|", "\\|").replaceAll(/\s+/g, " ").trim();
const head = (names) => [`| ${names.join(" | ")} |`, `|${" --- |".repeat(names.length)}`];
const line = (cells) => `| ${cells.map(cell).join(" | ")} |`;

/** `run`: the commit, the program and the time of the run. */
export function markdown({ rows, missing }, run, left = []) {
  const taken = rows.filter(({ own }) => own.length > 0);
  const open = taken.filter(({ reason }) => reason === null);
  const known = taken.filter(({ reason }) => reason !== null);
  const problems = taken.flatMap(({ name, own, others }) =>
    [...own, ...others].flatMap(({ language, theme, size, problems }) =>
      problems.map((problem) =>
        line([[name, size, language, theme].filter(Boolean).join(" "), problem]),
      ),
    ),
  );
  const states = (list) => [
    ...head([
      "State",
      "Draft",
      "Host",
      "How it was reached",
      "Pictures and what differs",
      "Reason",
    ]),
    ...list.map(({ name, draft, host, how, own, reason }) =>
      line([
        ...[name, `\`${draft}\``, host, how.join("; ") || "opened with the day of the draft"],
        own
          .map(
            ({ language, theme, share, file, difference }) =>
              `[${language} ${theme}](${file}) [${percent(share)}](${difference})`,
          )
          .join("<br>"),
        reason ?? "",
      ]),
    ),
  ];
  const measured = taken
    .flatMap(findingsOf)
    .map(({ state, kind, what, detail, where }) =>
      line([state, kind, `${what}${detail ? `: ${detail}` : ""}`, [...new Set(where)].join(", ")]),
    );
  const sizes = taken.flatMap(({ others }) => others);
  const part = (title, lines) => (lines.length > 0 ? [`## ${title}`, "", ...lines, ""] : []);
  const said = (list) => list.map(({ name, message }) => line([name, message]));
  return [
    "# The app beside its drafts",
    "",
    "Each picture has the draft at the left and the program at the right. The share is that of the pixels that differ.",
    "",
    `- Commit: ${run.commit}`,
    `- Program: ${run.program}`,
    `- Made: ${run.made}`,
    `- States: ${taken.length} of ${rows.length}, pictures: ${taken.reduce((sum, { own }) => sum + own.length, 0)}`,
    `- The same states in a window of 480 px (\`narrow\`) and with an interface of 200% (\`large\`): ${sizes.length} pictures`,
    "",
    ...part("Not reached", missing.length > 0 ? [...head(["State", "Why"]), ...said(missing)] : []),
    ...part(
      "Left behind",
      left.map((what) => `- ${what}`),
    ),
    ...part(
      "Measured",
      measured.length > 0
        ? [...head(["State", "What", "Where in it", "Picture"]), ...measured]
        : [],
    ),
    ...part("Differences without a reason", open.length > 0 ? states(open) : []),
    ...part("Differences with a reason", known.length > 0 ? states(known) : []),
    ...part(
      "Errors in the page",
      problems.length > 0 ? [...head(["Picture", "Error"]), ...problems] : [],
    ),
  ].join("\n");
}

/** The same for programs: one entry for each picture, in the order of the rows. */
export const json = ({ rows, missing }, run, left = []) => ({
  ...run,
  missing: missing.map(({ name, language, message, file }) => ({ name, language, message, file })),
  left,
  measured: rows.flatMap(findingsOf),
  pictures: rows.flatMap(({ name, draft, host, how, reason, own }) =>
    own.map(({ language, theme, share, sizes, file, difference, problems }) => ({
      ...{ state: name, draft, language, theme, host, how },
      ...{ commit: run.commit, program: run.program },
      ...{ share, sizes, picture: file, difference, reason, problems },
    })),
  ),
  others: rows.flatMap(({ name, others }) =>
    others.map(({ language, theme, size, file, problems }) => ({
      ...{ state: name, size, language, theme, picture: file, problems },
    })),
  ),
});
