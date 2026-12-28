// The places of the map while the project is on screen (docs/desktop.md section 12.3): a new layout
// begins from the last one, so a box keeps its column and its place when files come and go. It stands
// outside of the components: another tab does not make the map forget where things stood.
import { layoutCode, type CodeInput, type CodeLayout } from "./calc/code.ts";
import { layout } from "./calc/files.ts";
import { layoutNames, type NamesLayout } from "./calc/names.ts";
import type { Layout, MapInput, Size } from "./calc/types.ts";
import { sameFields } from "./same.ts";

interface Last<I, L> {
  input: I;
  layout: L;
}

export class Keeper {
  #files: Last<MapInput, Layout> | null = null;
  #names: Last<MapInput, NamesLayout> | null = null;
  #code: Last<CodeInput, CodeLayout> | null = null;
  /** The sheets have found their places: who calls whom and the first lines were known. */
  #isRead = false;
  /** The size of the canvas the project was first drawn on. Another one moves no box. */
  #room: Size | null = null;

  roomOf(now: Size): Size {
    this.#room ??= now;
    return this.#room;
  }

  /** The same input has the same answer, however often it is asked for. */
  files(input: MapInput): Layout {
    const last = this.#files;
    if (last && sameFields(last.input, input)) return last.layout;
    const kept = last && isWhole(last.input) ? last.layout.kept : null;
    const made = layout({ ...input, kept });
    this.#files = { input, layout: made };
    return made;
  }

  names(input: MapInput): NamesLayout {
    const last = this.#names;
    if (last && sameFields(last.input, input)) return last.layout;
    const across = last && isWhole(last.input) ? last.layout.across : undefined;
    const made = layoutNames({ ...input, across });
    this.#names = { input, layout: made };
    return made;
  }

  code(input: CodeInput): CodeLayout {
    const last = this.#code;
    if (last && sameFields(last.input, input)) return last.layout;
    const made = layoutCode({ ...input, kept: this.#isRead && last ? last.layout.kept : null });
    this.#code = { input, layout: made };
    return made;
  }

  /** The calls between the sheets are known, and the lines of all that are on screen. */
  codeIsRead(): void {
    this.#isRead = true;
  }

  get isCodeRead(): boolean {
    return this.#isRead;
  }
}

/** Places of a project that was still being read are not kept: who uses whom was not known yet. */
const isWhole = ({ graph }: MapInput): boolean => graph.indexing === null;

/** So many projects keep their places at a time. */
const PROJECTS = 5;
const keepers = new Map<string, Keeper>();

/** Every project has places of its own, also for when the person comes back to it. */
export function keeperOf(project: string): Keeper {
  const keeper = keepers.get(project) ?? new Keeper();
  keepers.delete(project);
  keepers.set(project, keeper);
  for (const old of keepers.keys()) {
    if (keepers.size <= PROJECTS) break;
    keepers.delete(old);
  }
  return keeper;
}
