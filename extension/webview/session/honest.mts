// What a host sends of a session (docs/extension.md section 22.2), for the tests: the shape of each
// record of `journal.session`. tests/ext/session.test.mjs records a session with the stand-in agent
// and holds tests/ext/fixtures/recorded-session.json to what the host answers today;
// recorded.test.tsx holds the page's fixture to the same shapes, so that no test of the page rests
// on a record no host sends. No imports: Node runs this file as it is.

/** What may be anything: the arguments of a sentence and what a tool was given. */
const FREE = new Set(["args", "input"]);

/**
 * The fields of a record with the type of each value, those of its objects too:
 * `{kind:edit,path:string,version:number}`. The words that tell records apart are part of it.
 */
export function shapeOf(record: unknown, key = ""): string {
  if (record === null) return "null";
  if (Array.isArray(record)) return `[${[...new Set(record.map((item) => shapeOf(item)))].sort()}]`;
  if (typeof record !== "object")
    return (key === "kind" || key === "phase") && typeof record === "string"
      ? record
      : typeof record;
  const fields = Object.entries(record)
    .map(([name, value]) => `${name}:${FREE.has(name) ? "any" : shapeOf(value, name)}`)
    .sort();
  return `{${fields}}`;
}

/** The shapes of the records of a `journal.session` answer: its session, events, steps and so on. */
export function shapesOf(answer: object): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(answer).map(([name, records]: [string, unknown]) => [
      name,
      [...new Set([records].flat().map((record) => shapeOf(record)))].sort(),
    ]),
  );
}

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const typeOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const names = (record: Fields) => Object.keys(record).sort().join(", ");

/**
 * What in `record` no host sends, given the records of the same list that a host sent: a set of
 * fields none of them has together (an edit with a version and a stored patch), or a value of a type
 * none of them has there. Records that say what they are (`kind`) are held to those of their kind.
 * Empty when a host sends such a record.
 */
export function unlike(record: unknown, sent: readonly unknown[], at: string): string[] {
  if (Array.isArray(record)) {
    const items = sent.flatMap((value) => (Array.isArray(value) ? (value as unknown[]) : []));
    return record.flatMap((item, index) => unlike(item, items, `${at}[${index}]`));
  }
  if (!isFields(record))
    return sent.some((value) => typeOf(value) === typeOf(record))
      ? []
      : [`${at} is ${typeOf(record)}`];
  const alike = sent
    .filter(isFields)
    .filter((other) => typeof record.kind !== "string" || other.kind === record.kind);
  const same = alike.filter((other) => names(other) === names(record));
  if (same.length === 0)
    return [
      `${at} has the fields ${names(record)}; a host sends ${
        [...new Set(alike.map(names))].join(" or ") || "no such record"
      }`,
    ];
  return Object.entries(record).flatMap(([name, value]) =>
    FREE.has(name)
      ? []
      : unlike(
          value,
          same.map((other) => other[name]),
          `${at}.${name}`,
        ),
  );
}
