// The LEMON webviews on screen, and the audit of each (docs/extension.md sections 6.10 and 6.14
// W15). A test asks a webview with `test.audit` (extension/webview/audit), which the shipped
// extension never sends, and the webview answers with the audit of docs/design/beta/audit.mjs run
// on its own document, two animation frames later.
//
// The panel classes keep their webviews private and need no test accessor: this module reads them
// from those fields (SessionWindow.panel, MapView.view, and the `panels` map of MapPanels,
// ChangesPanels, ImpactPanels, RevertPanels and RunPanels) and fails naming the class and the
// field when one is gone.
import * as vscode from "vscode";
import { activeChangesPanels, activeImpactPanels } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import { activeRevertPanels } from "../../src/revert";
import { activeRunPanels } from "../../src/runs";
import {
  AUDIT_ANSWER,
  AUDIT_REQUEST,
  CLICK_ANSWER,
  CLICK_REQUEST,
  INPUT_ANSWER,
  INPUT_REQUEST,
  MEASURE_ANSWER,
  MEASURE_REQUEST,
  REVEAL_ANSWER,
  REVEAL_REQUEST,
  type AuditAnswer,
  type ClickAnswer,
  type InputAnswer,
  type MeasureAnswer,
  type RevealAnswer,
} from "../../webview/audit/protocol";

/** The view of a LEMON webview (`document.body.dataset.view`, docs/extension.md section 23.1). */
export type LemonView = "session" | "map" | "mapView" | "changes" | "impact" | "revert" | "run";

interface Found {
  view: LemonView;
  webview: vscode.Webview;
  visible: boolean;
}

/** The longest a webview takes to answer an audit request. */
export const AUDIT_TIMEOUT_MS = 8000;
/** How often a request is posted within that time to a page that has not answered yet. */
const POST_EVERY_MS = 1000;

function field(owner: object, className: string, name: string): unknown {
  if (!(name in owner)) {
    throw new Error(
      `${className} has no field ${name}: the screenshot audit reads the LEMON webviews from it (extension/test/suite/webviews.ts).`,
    );
  }
  return (owner as Record<string, unknown>)[name];
}

/** Whether a webview panel or view shows; false once it was disposed. */
function shows(holder: { visible: boolean }): boolean {
  try {
    return holder.visible;
  } catch {
    return false;
  }
}

function fromMap(owner: object | null, className: string, view: LemonView): Found[] {
  if (!owner)
    throw new Error(`${className} is not registered: its ${view} tabs cannot be audited.`);
  const panels = field(owner, className, "panels");
  if (!(panels instanceof Map)) {
    throw new Error(`${className}.panels is no longer a Map of entries with a panel.`);
  }
  return [...panels.values()].map((entry: unknown) => {
    const panel = (entry as { panel?: vscode.WebviewPanel } | null)?.panel;
    if (!panel?.webview) throw new Error(`An entry of ${className}.panels has no panel.`);
    return { view, webview: panel.webview, visible: shows(panel) };
  });
}

/** Every LEMON webview that exists now, with whether it is on screen. */
export function lemonWebviews(lemon: LemonApi): Found[] {
  const found: Found[] = [];
  const session = field(lemon.window, "SessionWindow", "panel") as vscode.WebviewPanel | null;
  if (session) found.push({ view: "session", webview: session.webview, visible: shows(session) });
  const mapView = field(lemon.mapView, "MapView", "view") as vscode.WebviewView | null;
  if (mapView) found.push({ view: "mapView", webview: mapView.webview, visible: shows(mapView) });
  found.push(
    ...fromMap(lemon.map, "MapPanels", "map"),
    ...fromMap(activeChangesPanels(), "ChangesPanels", "changes"),
    ...fromMap(activeImpactPanels(), "ImpactPanels", "impact"),
    ...fromMap(activeRevertPanels(), "RevertPanels", "revert"),
    ...fromMap(activeRunPanels(), "RunPanels", "run"),
  );
  return found;
}

let asked = 0;

/**
 * Asks a page for its audit. VS Code hands the messages it held for a new page over 200 ms after
 * its document opened, whether or not the page's script has loaded (`loadTimeout` of its webview
 * pre/index.html), so a request to a tab that has just opened can reach nobody. An audit changes
 * nothing on the page: the request goes out again until the page answers, within the same time.
 */
function ask(target: Found, id: string, timeoutMs: number): Promise<AuditAnswer> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let again: NodeJS.Timeout | undefined;
    const subscription = target.webview.onDidReceiveMessage((message: unknown) => {
      const answer = message as Partial<AuditAnswer> | null;
      if (answer?.type !== AUDIT_ANSWER || answer.id !== id) return;
      clearTimeout(timer);
      clearInterval(again);
      subscription.dispose();
      resolve(answer as AuditAnswer);
    });
    const fail = (reason: string) => {
      clearTimeout(timer);
      clearInterval(again);
      subscription.dispose();
      reject(new Error(reason));
    };
    timer = setTimeout(
      () =>
        fail(`The ${target.view} webview did not answer audit request ${id} in ${timeoutMs} ms.`),
      timeoutMs,
    );
    const post = () =>
      Promise.resolve(target.webview.postMessage({ type: AUDIT_REQUEST, id })).then(
        (delivered) => {
          if (!delivered) fail(`The ${target.view} webview did not take audit request ${id}.`);
        },
        (error: unknown) =>
          fail(`Audit request ${id} to the ${target.view} webview: ${String(error)}`),
      );
    again = setInterval(() => void post(), POST_EVERY_MS);
    void post();
  });
}

/**
 * Audits every LEMON webview on screen for the shot `shot`. Each view of `required` must be on
 * screen: a shot of another tab, or of a closed one, fails here with what is on screen.
 */
export async function auditWebviews(
  lemon: LemonApi,
  required: readonly LemonView[],
  shot: string,
  timeoutMs = AUDIT_TIMEOUT_MS,
): Promise<AuditAnswer[]> {
  const all = lemonWebviews(lemon);
  const shown = all.filter((w) => w.visible);
  const names = (list: Found[]) => list.map((w) => w.view).join(", ") || "none";
  for (const view of required) {
    if (!shown.some((w) => w.view === view)) {
      throw new Error(
        `${shot}: no ${view} webview is on screen (on screen: ${names(shown)}; open: ${names(all)}).`,
      );
    }
  }
  const tag = shot.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return Promise.all(shown.map((w) => ask(w, `${tag}.${++asked}`, timeoutMs)));
}

let requests = 0;

/**
 * Posts a test request of extension/webview/audit (`test.click`, `test.input`, `test.reveal`,
 * `test.measure`) to the LEMON webview `view` that is on screen and waits for its answer.
 */
async function request<T extends ClickAnswer | InputAnswer | MeasureAnswer | RevealAnswer>(
  lemon: LemonApi,
  view: LemonView,
  what: string,
  message: Record<string, unknown>,
  answerType: T["type"],
  timeoutMs: number,
): Promise<T> {
  const target = lemonWebviews(lemon).find((w) => w.view === view && w.visible);
  if (!target) throw new Error(`${what}: no ${view} webview is on screen.`);
  const id = `${String(message.type).replace(/^test\./, "")}.${++requests}`;
  return new Promise<T>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const subscription = target.webview.onDidReceiveMessage((answer: unknown) => {
      const got = answer as Partial<T> | null;
      if (got?.type !== answerType || got.id !== id) return;
      clearTimeout(timer);
      subscription.dispose();
      resolve(got as T);
    });
    const fail = (reason: string) => {
      clearTimeout(timer);
      subscription.dispose();
      reject(new Error(reason));
    };
    timer = setTimeout(
      () => fail(`The ${view} webview did not answer ${id} (${what}) in ${timeoutMs} ms.`),
      timeoutMs,
    );
    Promise.resolve(target.webview.postMessage({ ...message, id })).then(
      (delivered) => {
        if (!delivered) fail(`The ${view} webview did not take ${id} (${what}).`);
      },
      (error: unknown) => fail(`${id} (${what}) to the ${view} webview: ${String(error)}`),
    );
  });
}

/**
 * Clicks the first element `selector` matches in the LEMON webview `view` that is on screen (the
 * test.click request of extension/webview/audit, answered only by a page the extension started in
 * test mode for the screenshots), for a state only a click brings: a menu, a form. Fails when no
 * such webview is on screen or when nothing matches. A webview repaints after the click: the
 * caller waits for the page it expects (`capture` does).
 */
export async function clickIn(
  lemon: LemonApi,
  view: LemonView,
  selector: string,
  timeoutMs = AUDIT_TIMEOUT_MS,
): Promise<void> {
  const message = { type: CLICK_REQUEST, selector };
  const answer = await request<ClickAnswer>(
    lemon,
    view,
    `click ${selector}`,
    message,
    CLICK_ANSWER,
    timeoutMs,
  );
  if (!answer.found) throw new Error(`click: nothing in the ${view} webview matches ${selector}.`);
}

/**
 * Types `value` into the first textarea or text input `selector` matches in the LEMON webview
 * `view` that is on screen (the test.input request of extension/webview/audit, answered only by a
 * page started in test mode for the screenshots), as a person types it: the page's own handlers
 * see the change. Fails when no such webview is on screen or when no text field matches.
 */
export async function inputIn(
  lemon: LemonApi,
  view: LemonView,
  selector: string,
  value: string,
  timeoutMs = AUDIT_TIMEOUT_MS,
): Promise<void> {
  const message = { type: INPUT_REQUEST, selector, value };
  const answer = await request<InputAnswer>(
    lemon,
    view,
    `input ${selector}`,
    message,
    INPUT_ANSWER,
    timeoutMs,
  );
  if (!answer.found)
    throw new Error(`input: no text field in the ${view} webview matches ${selector}.`);
}

/**
 * Scrolls the first element `selector` matches in the LEMON webview `view` that is on screen into
 * sight (the test.reveal request of extension/webview/audit), for a scene whose subject is below
 * the fold. Fails when nothing matches.
 */
export async function revealIn(
  lemon: LemonApi,
  view: LemonView,
  selector: string,
  timeoutMs = AUDIT_TIMEOUT_MS,
): Promise<void> {
  const message = { type: REVEAL_REQUEST, selector };
  const answer = await request<RevealAnswer>(
    lemon,
    view,
    `reveal ${selector}`,
    message,
    REVEAL_ANSWER,
    timeoutMs,
  );
  if (!answer.found) throw new Error(`reveal: nothing in the ${view} webview matches ${selector}.`);
}

/**
 * How the first element of each selector is laid out in the LEMON webview `view` that is on screen
 * (the test.measure request of extension/webview/audit), two frames after it is asked.
 */
export function measureIn(
  lemon: LemonApi,
  view: LemonView,
  selectors: readonly string[],
  timeoutMs = AUDIT_TIMEOUT_MS,
): Promise<MeasureAnswer> {
  const message = { type: MEASURE_REQUEST, selectors };
  return request(lemon, view, "measure", message, MEASURE_ANSWER, timeoutMs);
}

/** Posts `message` to the LEMON webview `view` that is on screen, as the extension would. */
export async function postTo(lemon: LemonApi, view: LemonView, message: unknown): Promise<void> {
  const target = lemonWebviews(lemon).find((w) => w.view === view && w.visible);
  if (!target) throw new Error(`post: no ${view} webview is on screen.`);
  if (!(await target.webview.postMessage(message))) {
    throw new Error(`The ${view} webview did not take the message.`);
  }
}
