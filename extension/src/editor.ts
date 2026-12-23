// Editor: CodeLens, hover card and gutter bars from journal.blame (docs/extension.md sections 6.9
// and 18), on the files of this computer and on the read-only documents of desktop's files. The text
// of the lenses and the card is ./codelens.ts.
import * as vscode from "vscode";
import { journalOf, type BlameManager, type BlameEntry, type BlameTarget } from "./blame";
import type { LensBlock } from "./codelens";
import {
  blocksOf,
  commandLink,
  editingNowOf,
  escapeMd,
  isEventRange,
  lensesFor,
  localizer,
  onDidChangeEditingNow,
  orderedLenses,
  spacedBlocks,
  onDidChangeLanguage,
  outsideCard,
  stepOf,
  whyCard,
} from "./codelens";
import { VERSION_SCHEME } from "./diff";
import { commandBehind, EpisodeDetails } from "./window/episodeDetails";
import { ACTOR_COLORS, isAgent } from "./format";
import type { Language } from "./l10n";
import { inWords } from "./refusal";
import { activeRemote, REMOTE_HOST } from "./remote";
import type { LemonService } from "./service";
import type { Actor, Session } from "./shared/journal";

export { commandLink, escapeMd, lensesFor, whyCard };

/** Argument of lemon.showDiff and lemon.whyChanged from a lens or a hover link. */
export interface DiffTarget {
  /** The host that holds the file: `local` when left out. */
  host?: string;
  workspace: string;
  /** Event that wrote the lines. */
  event: number;
  /** Its episode; null for an event before its session's first instruction. */
  episode: number | null;
  path: string;
  /** The version the event stored, when the caller knows it. */
  version?: number;
}

export interface WhyTarget {
  uri: string;
  line: number;
}

/**
 * The lenses the editor was last given for a document: which version of the text they were made
 * for, which version of the blame they came from, and how many. VS Code has no event for a painted
 * lens; a lens the provider returned for the current text and blame is what it draws, so the tests
 * wait for this and not for a fixed time. A change of the language, the blame or the service can
 * make VS Code ask for the lenses again at any moment, so the tests also need the language the
 * lenses were made in: a serve after a request is not the serve of the language the request asked for.
 */
export interface LensServed {
  seq: number;
  uri: string;
  /** `document.version` when the lenses were asked for. */
  version: number;
  /** `document.version` the blame was computed for; null when there was no blame. */
  blameVersion: number | null;
  count: number;
  /** The language of the text of these lenses; null when the localizer does not name one. */
  language: Language | null;
}

export const lensServed: {
  seq: number;
  last: LensServed | undefined;
  /** The newest of each document, by URI. */
  byUri: Map<string, LensServed>;
} = {
  seq: 0,
  last: undefined,
  byUri: new Map(),
};

/** How many answers of desktop `desktopDetails` keeps. */
const DESKTOP_ANSWERS = 60;

/**
 * The details of desktop's episodes, read over the link. The lenses of a document are asked for
 * again on every change of the window, so an answer is kept until desktop has a newer event in that
 * workspace, and while the link is down.
 */
export function desktopDetails(): EpisodeDetails {
  const answers = new Map<string, { last: number; answer: Promise<unknown> }>();
  const call = (method: string, params: { workspace: string }, timeoutMs?: number) => {
    const key = `${method} ${JSON.stringify(params)}`;
    const last = activeRemote()?.watch?.lastOf[params.workspace] ?? 0;
    const have = answers.get(key);
    const journal = journalOf({ journal: null }, REMOTE_HOST);
    if (have && (have.last === last || !journal)) return have.answer;
    if (!journal)
      return Promise.reject(
        new Error(inWords("remote.error.noAnswer", "desktop does not answer.")),
      );
    const answer: Promise<unknown> = journal.call(method as never, params as never, timeoutMs);
    answers.delete(key);
    if (answers.size >= DESKTOP_ANSWERS) answers.delete(answers.keys().next().value as string);
    answers.set(key, { last, answer });
    // A failed read is not kept: the next one asks again.
    answer.catch(() => {
      if (answers.get(key)?.answer === answer) answers.delete(key);
    });
    return answer;
  };
  // Nothing of desktop is in the memory of this computer's service.
  const service = { journal: { call }, stateByWorkspace: () => undefined };
  return new EpisodeDetails(service as unknown as LemonService);
}

const GUTTER_ACTORS: Actor[] = ["claude-code", "codex", "cursor", "person", "git", "other"];

type GutterStyle = "solid" | "dotted";
const gutterKey = (actor: Actor, style: GutterStyle) => `${actor}:${style}`;

/** The bar of a range: dotted for Likely and By command, none for lines nobody owns. */
export function gutterOf(range: {
  actor: Actor | null;
  unattributed: boolean;
  confidence: { level: string } | null;
}): { actor: Actor; style: GutterStyle } | undefined {
  if (range.actor === null || range.unattributed) return undefined;
  const level = range.confidence?.level;
  return {
    actor: range.actor,
    style: level === "likely" || level === "command" ? "dotted" : "solid",
  };
}

export class EditorFeatures implements vscode.Disposable {
  private readonly lensEmitter = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly types = new Map<string, vscode.TextEditorDecorationType>();

  constructor(
    private readonly service: LemonService,
    private readonly blame: BlameManager,
    private readonly details: EpisodeDetails,
    private readonly desktop: EpisodeDetails = desktopDetails(),
  ) {
    // Solid for what is known, dotted for Likely and By command (section 6.9).
    for (const actor of GUTTER_ACTORS) {
      for (const style of ["solid", "dotted"] as const) {
        this.types.set(
          gutterKey(actor, style),
          vscode.window.createTextEditorDecorationType({
            isWholeLine: true,
            borderStyle: style,
            borderWidth: style === "solid" ? "0 0 0 2px" : "0 0 0 3px",
            borderColor: new vscode.ThemeColor(ACTOR_COLORS[actor]),
          }),
        );
      }
    }
    const selector: vscode.DocumentSelector = [{ scheme: "file" }, { scheme: VERSION_SCHEME }];
    this.subscriptions.push(
      vscode.languages.registerCodeLensProvider(selector, {
        onDidChangeCodeLenses: this.lensEmitter.event,
        provideCodeLenses: (doc) => this.provideLenses(doc),
      }),
      vscode.languages.registerHoverProvider(selector, {
        provideHover: (doc, position) => this.provideHover(doc, position),
      }),
      blame.onDidChange(() => this.refresh()),
      service.onDidChange(() => this.lensEmitter.fire()),
      // The lenses and the hover speak the chosen language, and change with it (section 6.13).
      onDidChangeLanguage(() => this.refresh()),
      // The followed edit of section 6.8 is said by the row of its lines: no second row.
      onDidChangeEditingNow(() => this.lensEmitter.fire()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("lemon.editor")) this.refresh();
      }),
    );
    this.decorate();
  }

  private refresh(): void {
    this.lensEmitter.fire();
    this.decorate();
  }

  private enabled(key: "codeLens" | "decorations"): boolean {
    return vscode.workspace.getConfiguration("lemon.editor").get<boolean>(key, true);
  }

  /** The episodes of the host that holds a file, and what this window has in memory of them. */
  private known(target: BlameTarget) {
    return target.host === REMOTE_HOST
      ? { details: this.desktop, state: undefined }
      : { details: this.details, state: this.service.stateByWorkspace(target.workspace) };
  }

  private async provideLenses(doc: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!this.enabled("codeLens")) return [];
    // The versions of this computer (a side of a diff) have no lens row.
    if (doc.uri.scheme === VERSION_SCHEME && !this.blame.target(doc)) return [];
    const version = doc.version;
    const entry = await this.blame.ensure(doc);
    const target = this.blame.target(doc);
    const serve = (lenses: vscode.CodeLens[]): vscode.CodeLens[] => {
      const served: LensServed = {
        seq: ++lensServed.seq,
        uri: doc.uri.toString(),
        version,
        blameVersion: entry?.version ?? null,
        count: lenses.length,
        // Read when the lenses are ready: their text was made a moment ago, with no await between.
        language: localizer().language ?? null,
      };
      lensServed.last = served;
      lensServed.byUri.set(served.uri, served);
      return lenses;
    };
    if (!entry || !target || entry.ranges.length === 0) return serve([]);
    const { details, state } = this.known(target);
    const now = Date.now();
    const l = localizer();
    // The edit Follow highlights (section 6.8): its lines have the one row, which says `Editing`
    // while the session runs.
    const followed = editingNowOf(doc.uri.toString());
    const isFollowed = (block: LensBlock) =>
      followed !== undefined && block.ranges.some((range) => range.event === followed.event);
    // In a document of desktop Follow draws that row itself (./follow.ts), on its first lines.
    const drawn =
      followed && target.host === REMOTE_HOST
        ? entry.ranges.find((range) => range.event === followed.event)
        : undefined;
    const blocks = spacedBlocks(blocksOf(entry.ranges), isFollowed).filter(
      (block) => !drawn || !block.ranges.includes(drawn),
    );
    const vias = await Promise.all(
      blocks.map((block) =>
        block.actor !== null &&
        isAgent(block.actor) &&
        block.episode !== null &&
        block.event !== null &&
        !block.unattributed
          ? details.via(target.workspace, block.episode, block.event)
          : undefined,
      ),
    );
    // The step of each agent block's latest edit, among the steps of its session (a plan of an
    // earlier episode stays the session's plan, section 9.1); the details are cached by their seq.
    const steps = await Promise.all(
      blocks.map(async (block) => {
        if (block.actor === null || !isAgent(block.actor) || block.unattributed) return undefined;
        if (block.episode === null || block.event === null) return undefined;
        const detail = await details.ofEvent(target.workspace, block.episode, block.event);
        const known = detail ? await details.sessionSteps(target.workspace, detail) : [];
        return stepOf(known, block.episode, block.event, block.at, l);
      }),
    );
    const episodes = await Promise.all(
      blocks.map(async ({ episode, event }) => {
        if (episode === null) return undefined;
        if (target.host !== REMOTE_HOST) return state?.episodes.get(episode);
        return (await details.ofEvent(target.workspace, episode, event ?? 0))?.episode;
      }),
    );
    return serve(
      blocks.flatMap((block, i) => {
        const lenses = lensesFor(block, {
          uri: doc.uri,
          host: target.host,
          workspace: target.workspace,
          path: target.path,
          episode: episodes[i],
          tool: this.sessionOf(target, block.session)?.tool,
          now,
          lineCount: doc.lineCount,
          l,
          via: vias[i],
          step: steps[i],
          editing: isFollowed(block) ? (followed?.path ?? undefined) : undefined,
        });
        // Keep the actionable commands visible when the attribution sentence is wide.
        return orderedLenses(lenses);
      }),
    );
  }

  /** A session of the file's host, as the window knows it now. */
  private sessionOf(target: BlameTarget, session: number | null): Session | undefined {
    if (session === null) return undefined;
    return target.host === REMOTE_HOST
      ? activeRemote()?.watch?.sessions.get(target.workspace)?.get(session)
      : this.known(target).state?.sessions?.get(session);
  }

  private async provideHover(
    doc: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Hover | undefined> {
    const entry: BlameEntry | undefined = this.blame.get(doc);
    const target = this.blame.target(doc);
    if (!entry || !target) return undefined;
    const line = position.line + 1;
    const range = entry.ranges.find((r) => r.start <= line && line <= r.end);
    if (!range) return undefined;
    const l = localizer();
    const at = new vscode.Range(range.start - 1, 0, range.end - 1, 0);
    if (range.unattributed || !isEventRange(range)) {
      return new vscode.Hover(
        outsideCard({
          start: range.start,
          end: range.end,
          confidence: range.confidence,
          l,
          uri: doc.uri,
          line: range.start - 1,
          host: target.host,
        }),
        at,
      );
    }
    const { details, state } = this.known(target);
    const detail = await details.ofEvent(target.workspace, range.episode, range.event);
    const assumptions = (detail?.decisions ?? []).filter((d) => d.status === "assumption");
    const card = whyCard({
      range,
      start: range.start,
      end: range.end,
      uriPath: target.path,
      host: target.host,
      workspace: target.workspace,
      detail,
      episode:
        (range.episode === null ? undefined : state?.episodes.get(range.episode)) ??
        detail?.episode,
      session:
        (target.host === REMOTE_HOST ? detail?.session : undefined) ??
        this.sessionOf(target, range.session),
      via: commandBehind(detail?.events ?? [], range.event),
      steps: detail ? await details.sessionSteps(target.workspace, detail) : [],
      l,
      assumptions: assumptions
        .map((d) => state?.decisions.get(d.id) ?? d)
        .filter((d) => d.status === "assumption"),
    });
    return new vscode.Hover(card, at);
  }

  /** Gutter bars in the actor color for every attributed line, dotted for Likely and By command. */
  decorate(): void {
    const on = this.enabled("decorations");
    for (const editor of vscode.window.visibleTextEditors) {
      const entry = this.blame.get(editor.document);
      const last = editor.document.lineCount - 1;
      const byKey = new Map<string, vscode.Range[]>();
      if (on && entry) {
        for (const r of entry.ranges) {
          const bar = gutterOf(r);
          if (!bar || r.start - 1 > last) continue;
          const key = gutterKey(bar.actor, bar.style);
          const list = byKey.get(key) ?? [];
          list.push(new vscode.Range(r.start - 1, 0, Math.min(r.end - 1, last), 0));
          byKey.set(key, list);
        }
      }
      for (const [key, type] of this.types) editor.setDecorations(type, byKey.get(key) ?? []);
    }
  }

  dispose(): void {
    for (const s of this.subscriptions) s.dispose();
    for (const t of this.types.values()) t.dispose();
    this.lensEmitter.dispose();
  }
}
