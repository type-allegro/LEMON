// The audit request of the e2e screenshots and its answer (docs/extension.md section 6.14 W15).
// No DOM and no imports: the webview (./index.ts) and the VS Code suites (extension/test/suite)
// both use it.

/** The request a test posts to a LEMON webview: `{ type, id }`. */
export const AUDIT_REQUEST = "test.audit";
/** The answer the webview posts back. */
export const AUDIT_ANSWER = "test.audited";

/** The click request a test posts to a LEMON webview: `{ type, id, selector }`. */
export const CLICK_REQUEST = "test.click";
/** The answer the webview posts back: whether the selector matched an element, and it was clicked. */
export const CLICK_ANSWER = "test.clicked";

/**
 * The input request a test posts to a LEMON webview: `{ type, id, selector, value }`, for a scene
 * that types a text into a field (the composer's task before the New Run form opens).
 */
export const INPUT_REQUEST = "test.input";
/** The answer: whether the selector matched a text field, and its value was set. */
export const INPUT_ANSWER = "test.typed";
/** The longest text an input request sets, as long as a prompt (section 23.3). */
export const INPUT_LIMIT = 20_000;

/**
 * The measure request a test posts to a LEMON webview: `{ type, id, selectors }`, for a rule that
 * holds at every width of the page and that no frame of one width can show.
 */
export const MEASURE_REQUEST = "test.measure";
/** The answer: the width of the page, and the first element of each selector as it is laid out. */
export const MEASURE_ANSWER = "test.measured";

/**
 * The reveal request a test posts to a LEMON webview: `{ type, id, selector }`, for a scene whose
 * subject lies below the fold: the page scrolls as far as the element needs, as a person would.
 */
export const REVEAL_REQUEST = "test.reveal";
/** The answer: whether the selector matched an element. */
export const REVEAL_ANSWER = "test.revealed";

/** An element on the page, in CSS pixels. */
export interface Measured {
  text: string;
  width: number;
  /** How much of its width the page, or a box around it that hides its overflow, cuts off. */
  cut: number;
  /** How much wider its content is than the element shows. */
  over: number;
  /** How much of its content lies below what it shows: 0 for a list at its end. */
  below: number;
}

export interface MeasureAnswer {
  type: typeof MEASURE_ANSWER;
  /** The `id` of the request. */
  id: string;
  /** The width of the page. */
  width: number;
  /** One for each selector, in order; null when it matches nothing or nothing that is laid out. */
  parts: (Measured | null)[];
}

export interface InputAnswer {
  type: typeof INPUT_ANSWER;
  /** The `id` of the request. */
  id: string;
  found: boolean;
}

/** One finding of the audit of docs/design/beta/audit.mjs. */
export interface AuditFinding {
  kind: "contrast" | "clipped" | "overflow" | "sideways" | "overlap";
  /** For contrast: the ratio found and the ratio needed. */
  ratio?: number;
  need?: number;
  text: string;
  /** Up to four ancestors of the element, as tag.class > tag.class. */
  at: string;
  /** For a region that scrolls sideways: the widest child, which makes it so, as `at`. */
  by?: string;
}

/** What docs/design/beta/audit.mjs returns. */
export interface AuditResult {
  /** How many visible text nodes the audit read. */
  texts: number;
  findings: AuditFinding[];
  /** How many cut texts end in an ellipsis (allowed). */
  ellipsis: number;
}

export interface AuditAnswer extends AuditResult {
  type: typeof AUDIT_ANSWER;
  /** The `id` of the request. */
  id: string;
  /** The view of the page (`document.body.dataset.view`). */
  view: string;
  /** The language the page shows (`<html lang>`, set from `init`). */
  lang: string;
  /** True while the page shows a loading state (an element with `aria-busy="true"`). */
  busy: boolean;
  /** The size of the page, in CSS pixels. */
  width: number;
  height: number;
  visibility: string;
}

export interface RevealAnswer {
  type: typeof REVEAL_ANSWER;
  /** The `id` of the request. */
  id: string;
  found: boolean;
}

export interface ClickAnswer {
  type: typeof CLICK_ANSWER;
  /** The `id` of the request. */
  id: string;
  found: boolean;
}
