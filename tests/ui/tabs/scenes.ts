// The moments of the reference's story that the two tabs are looked at in, and what the made-up host
// of that story does not know: the requests that rules and the person answered.
import type { Decision } from "../../../shared/journal.ts";
import type { Approval, ApprovalRule } from "../../../shared/session.ts";
import type { Canned } from "../bridge.ts";
import type { View } from "../harness.ts";
import { APPROVALS, PROJECT } from "../story/approvals.ts";
import { time } from "../story/engine.ts";
import { goAway, lookAt, settled, type TabOptions } from "./open.ts";

export { approval, APPROVALS, PROJECT } from "../story/approvals.ts";

// ---- the requests ------------------------------------------------------------------------------

export const listOf = (approvals: readonly Approval[]): Canned => ({
  result: { approvals: [...approvals] },
});

// ---- the rules and the decisions ---------------------------------------------------------------

export const rule = (id: string, match: ApprovalRule["match"], change = {}): ApprovalRule => ({
  ...{ id, workspace: PROJECT, agent: "*", toolName: "Bash", match, session: null, risk: [] },
  ...{ created: time(-3000), seq: 1 },
  ...change,
});

export const decision = (id: number, value: string, change = {}): Decision =>
  ({
    ...{ id, number: id, workspace: PROJECT, key: value, value, status: "decided" },
    ...{ actor: "person", session: null, episode: null, event: null, rationale: null, paths: [] },
    ...{ supersedes: null, replacedBy: null, created: time(5), confirmed: null, seq: 1 },
    ...change,
  }) as Decision;

// ---- the undo ----------------------------------------------------------------------------------

export const said = (text: string, code = "") => ({ code, args: {}, text });

const EPISODE = 71;
/** The undo itself, which can be undone again. */
export const BACK = { kind: "episode", episode: EPISODE };
export const askOf = (target: object): string =>
  `revert.preview ${JSON.stringify({ workspace: PROJECT, target })}`;

/** The host undoes a set, and takes that back too. */
export const UNDONE: Record<string, Canned> = {
  "revert.apply": {
    result: { revert: "r-1", files: ["src/store.mjs"], session: 1, episode: EPISODE },
  },
  [askOf(BACK)]: {
    result: {
      ...{ id: "undo-9", digest: "d-9", target: BACK, title: said("x"), ok: true, refusal: null },
      ...{ pause: null, also: [], ways: [] },
      files: [
        {
          ...{ path: "src/store.mjs", tree: "", action: "restore", why: said(""), conflict: null },
          ...{ current: { sha256: "1", text: "a\n" }, result: { text: "b\n" } },
        },
      ],
    },
  },
};

const later = (path: string, actor: string, when: string) => ({
  ...{ path, tree: "", action: "refused", why: said(`${actor}, ${when}`) },
  ...{ current: { sha256: "1", text: "" }, result: null },
  conflict: {
    reason: said("These lines were changed later."),
    left: { label: said("14:23"), lines: ["one"], start: 9 },
    right: { label: said(`Codex, ${when}`), lines: ["two"], start: 9, actor },
  },
});

/** The only other way on the host offers here. */
export const OTHER = { kind: "hunks", scope: { task: "step:x" }, path: "src/store.mjs", tree: "" };

/** A later change of the same lines is in the way, and the host says how to go on. */
export const REFUSED: Canned = {
  result: {
    ...{ id: "undo-2", digest: "d-2", target: { kind: "file" }, title: said("x"), ok: false },
    ...{ refusal: said("Codex changed the same lines later."), pause: null, also: [] },
    files: [later("src/store.mjs", "codex", "14:31")],
    ways: [
      { target: OTHER, label: said("Only the other lines"), effect: said("Leaves line 9.") },
      { target: null, label: said("Preview again"), effect: said("Reads the files again.") },
    ],
  },
};

/** It does more than write files back. */
export const MORE: Canned = {
  result: {
    ...{ id: "undo-3", digest: "d-3", target: { kind: "file" }, title: said("x"), ok: true },
    ...{ refusal: null, pause: { session: 1, sessions: [1, 2] }, ways: [] },
    also: [
      { kind: "retire", decision: 8, text: said("Drops the assumption “One file a month”") },
      { kind: "note", text: said("node_modules stays as it is") },
    ],
    files: ["src/store.mjs", "src/new.mjs"].map((path, i) => ({
      ...{ path, tree: "", action: i === 0 ? "restore" : "delete", why: said(""), conflict: null },
      ...{ current: { sha256: "1", text: "a\nb\n" }, result: { text: i === 0 ? "a\n" : null } },
    })),
  },
};

// ---- the pictures ------------------------------------------------------------------------------

export interface Picture extends TabOptions {
  /** What happens before the picture is taken. */
  act?: (view: View) => Promise<void>;
}

/** Chooses the set whose bar has this time, as the reference shows one that is not the newest. */
const choose = (time: string) => async (view: View) => {
  await view.page.locator(`.tl-bar[aria-label^="${time} "], .tl-set:has-text("${time}")`).click();
};

/** The set of the reference is taken back, and the toast stands. */
const undo = async (view: View) => {
  await choose("14:23")(view);
  await settled(view);
  await view.page.locator(".tl-undo-answers button").first().click();
  await view.page.locator(".tl-toast-way").waitFor();
};

/** Decisions of the day itself, and one whose words are longer than their place. */
const DECIDED: Canned = {
  result: {
    decisions: [
      decision(1, "Amounts are kept in cents."),
      decision(2, "Months are split by local time.", {
        ...{ status: "confirmed", actor: "codex", created: time(12), confirmed: time(31) },
      }),
      decision(3, "The columns of the list never change, whatever is added to the table later on."),
      decision(4, "One file a month", { status: "assumption", actor: "codex" }),
    ],
  },
};

const add = async (view: View) => {
  await view.page.locator(".tl-add > button").click();
  await view.page.locator(".tl-field").fill("Amounts are kept in cents");
  await view.page.locator(".tl-add-form button").click();
  await view.page.locator(".tl-toast").waitFor();
};

const rules = { tab: "rules", answers: { "approval.list": listOf(APPROVALS) } } as const;
const NARROW = { width: 420, height: 900 };
/** The least window that is not narrow. */
const SMALL = { width: 760, height: 620 };
const DECISIONS = { ...rules.answers, "journal.decisions": DECIDED };

/** By the name the reference gives the scene, or one of its own. */
export const PICTURES: Record<string, Picture> = {
  "pro-changes": { scene: "pro-changes", tab: "changes", act: choose("14:23") },
  "pro-changes-later": { scene: "pro-change", tab: "changes" },
  "pro-changes-apply": { scene: "pro-apply", tab: "changes" },
  "pro-changes-narrow": { scene: "pro-changes", tab: "changes", size: NARROW },
  "pro-changes-then": {
    ...{ scene: "pro-changes", tab: "changes", act: (view) => lookAt(view, time(36)) },
  },
  "pro-changes-then-narrow": {
    ...{ scene: "pro-changes", tab: "changes", size: NARROW },
    act: (view) => lookAt(view, time(36)),
  },
  "pro-changes-away": { scene: "pro-changes", tab: "changes", act: goAway },
  "pro-changes-undone": {
    ...{ scene: "pro-changes", tab: "changes", answers: UNDONE, act: undo },
  },
  "pro-changes-refused": {
    ...{ scene: "pro-changes", tab: "changes", answers: { "revert.preview": REFUSED } },
    act: choose("14:23"),
  },
  "pro-changes-more": {
    ...{ scene: "pro-changes", tab: "changes", answers: { "revert.preview": MORE } },
    act: choose("14:23"),
  },
  "pro-changes-small": { scene: "pro-apply", tab: "changes", size: SMALL },
  "pro-rules": { scene: "pro-rules", ...rules },
  "pro-rules-apply": { scene: "pro-apply", ...rules },
  "pro-rules-narrow": { scene: "pro-rules", ...rules, size: NARROW },
  "pro-rules-small": { scene: "pro-rules", ...rules, size: SMALL },
  "pro-rules-then": { scene: "pro-apply", ...rules, act: (view) => lookAt(view, time(36)) },
  "pro-rules-then-narrow": {
    ...{ scene: "pro-apply", ...rules, size: NARROW, act: (view) => lookAt(view, time(36)) },
  },
  "pro-rules-away": { scene: "pro-rules", ...rules, act: goAway },
  "pro-rules-add": { ...{ scene: "pro-rules", tab: "rules", answers: DECISIONS, act: add } },
  "pro-rules-add-narrow": {
    ...{ scene: "pro-rules", tab: "rules", answers: DECISIONS, act: add, size: NARROW },
  },
};
