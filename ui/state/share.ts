// An answer of the host brings new objects for everything it holds, also for what did not change.
// `share` puts the old ones back in their places, so a component that reads one step is drawn again
// only when this step is another one.

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function sharedList(before: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
  const known = new Map<unknown, unknown>();
  for (const item of before) if (isFields(item) && "id" in item) known.set(item.id, item);
  const list = next.map((item, i) =>
    share(isFields(item) && known.has(item.id) ? known.get(item.id) : before[i], item),
  );
  return list.length === before.length && list.every((item, i) => item === before[i])
    ? before
    : list;
}

function sharedFields(before: Fields, next: Fields): Fields {
  const names = Object.keys(next);
  const all = Object.fromEntries(names.map((name) => [name, share(before[name], next[name])]));
  const same =
    names.length === Object.keys(before).length &&
    names.every((name) => name in before && all[name] === before[name]);
  return same ? before : all;
}

/** `next` with every part taken from `before` that is equal. Things of a list are found by `id`. */
export function share<T>(before: T | undefined, next: T): T {
  if (Object.is(before, next)) return next;
  if (Array.isArray(before) && Array.isArray(next)) return sharedList(before, next) as T;
  if (isFields(before) && isFields(next)) return sharedFields(before, next) as T;
  return next;
}
