// How much each project takes (`app.storage`, docs/desktop.md section 14.4).
import type { AppStorage, Project } from "../../../shared/app.ts";
import { formatNumber } from "../../l10n/index.ts";

const UNITS = ["KB", "MB", "GB"] as const;

/** One digit behind the point only while the number is small. */
const round = (value: number) => (value < 10 ? Math.round(value * 10) / 10 : Math.round(value));

export function sizeText(bytes: number): string {
  // A file of a few bytes is not nothing.
  let value = Math.ceil(bytes / 1000);
  let unit = 0;
  while (round(value) >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${formatNumber(round(value), { maximumFractionDigits: 1 })} ${UNITS[unit]}`;
}

export interface RecordRow {
  /** Empty for the projects that are not in the list. */
  id: string;
  /** Null for the projects that were removed from the list: the host knows only their IDs. */
  name: string | null;
  above: string | null;
  bytes: number;
  /** What is emptied with this row. */
  projects: string[];
}

export function rowsOf(storage: AppStorage, projects: readonly Project[]): RecordRow[] {
  const bytes = new Map(storage.projects.map((one) => [one.id, one.bytes]));
  const rows = projects
    .toSorted((a, b) => b.called - a.called)
    .flatMap(({ id, name, above }): RecordRow[] => {
      const size = bytes.get(id);
      return size === undefined ? [] : [{ id, name, above, bytes: size, projects: [id] }];
    });
  const listed = new Set(projects.map(({ id }) => id));
  const others = storage.projects.filter(({ id }) => !listed.has(id));
  if (others.length === 0) return rows;
  return [
    ...rows,
    {
      id: "",
      name: null,
      above: null,
      bytes: others.reduce((sum, one) => sum + one.bytes, 0),
      projects: others.map(({ id }) => id),
    },
  ];
}
