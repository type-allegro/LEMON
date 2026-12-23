// Runs the audit of the beta mockups (docs/design/beta/audit.mjs) on this webview's own document
// when an e2e test asks (docs/extension.md sections 6.10 and 6.14 W15), and clicks or types for a
// scene that needs a state only a click or text brings. It listens only on a page whose body has
// `data-test-audit="on"`, which the extension writes only when VS Code runs it in test mode for
// the screenshots (extension/src/window/page.ts); a shipped page has no listener.
//
// The answer comes two animation frames after the request, as `rendered` does (section 5.5): the
// audit reads the frame the browser composited, which a screenshot taken after the answer shows.
import { auditPage } from "../../../docs/design/beta/audit.mjs";
import {
  AUDIT_ANSWER,
  AUDIT_REQUEST,
  CLICK_ANSWER,
  CLICK_REQUEST,
  INPUT_ANSWER,
  INPUT_LIMIT,
  INPUT_REQUEST,
  MEASURE_ANSWER,
  MEASURE_REQUEST,
  REVEAL_ANSWER,
  REVEAL_REQUEST,
  type AuditAnswer,
  type AuditResult,
  type ClickAnswer,
  type InputAnswer,
  type MeasureAnswer,
  type Measured,
  type RevealAnswer,
} from "./protocol";

export * from "./protocol";

const ID = /^[A-Za-z0-9._-]{1,100}$/;

/** The first element `selector` matches; a selector that is not a string, too long or bad finds none. */
function first(selector: unknown): Element | null {
  if (typeof selector !== "string" || selector.length > 300) return null;
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

/**
 * Types `value` into a textarea or a text input as a person does: the value goes through the
 * element's own setter, so React's tracker sees a change, and an `input` event that bubbles makes
 * React call the field's onChange. In a select it chooses the option of that value.
 */
function typeInto(target: Element | null, value: unknown): boolean {
  if (typeof value !== "string" || value.length > INPUT_LIMIT) return false;
  if (target instanceof HTMLSelectElement) {
    if (![...target.options].some((option) => option.value === value)) return false;
    // The list opens where the select is on screen: the focus scrolls it there.
    target.focus();
    target.value = value;
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const field =
    target instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : target instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : null;
  const set = field && Object.getOwnPropertyDescriptor(field, "value")?.set;
  if (!target || !set) return false;
  set.call(target, value);
  target.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

/** What of `target` the page shows; null when it is not laid out. */
function measured(target: Element | null): Measured | null {
  if (!target) return null;
  const box = target.getBoundingClientRect();
  if (box.width === 0) return null;
  let [left, right] = [Math.max(0, box.left), Math.min(window.innerWidth, box.right)];
  for (let e = target.parentElement; e && e !== document.body; e = e.parentElement) {
    if (getComputedStyle(e).overflowX === "visible") continue;
    const clip = e.getBoundingClientRect();
    [left, right] = [Math.max(left, clip.left), Math.min(right, clip.right)];
  }
  return {
    text: target.textContent ?? "",
    width: box.width,
    cut: box.width - Math.max(0, right - left),
    over: Math.max(0, target.scrollWidth - target.clientWidth),
    below: Math.max(0, target.scrollHeight - target.clientHeight - target.scrollTop),
  };
}

/** Answers each audit request with the audit of the page; returns the function that stops it. */
export function answerAudits(
  post: (answer: AuditAnswer) => void,
  view: string | undefined,
  audit: () => AuditResult = auditPage,
): () => void {
  if (document.body.dataset.testAudit !== "on") return () => {};
  const onMessage = (event: MessageEvent) => {
    const m: unknown = event.data;
    if (typeof m !== "object" || m === null) return;
    const { type, id, selector, selectors, value } = m as {
      type?: unknown;
      id?: unknown;
      selector?: unknown;
      selectors?: unknown;
      value?: unknown;
    };
    if (typeof id !== "string" || !ID.test(id)) return;
    if (type === INPUT_REQUEST) {
      // Text a scene types into a field before its shot (the composer's task), answered whether
      // the selector matched a textarea or a text input that took it.
      const answer: InputAnswer = {
        type: INPUT_ANSWER,
        id,
        found: typeInto(first(selector), value),
      };
      post(answer as unknown as AuditAnswer);
      return;
    }
    if (type === CLICK_REQUEST) {
      // A click for the screenshots that need a state only a click brings (a menu, a form): the
      // first element the selector matches, answered whether there was one. A bad selector finds none.
      const target = first(selector);
      if (target instanceof HTMLElement) target.click();
      // The page's post function sends any message (index.tsx); the click answer is not an audit.
      const answer: ClickAnswer = { type: CLICK_ANSWER, id, found: target instanceof HTMLElement };
      post(answer as unknown as AuditAnswer);
      return;
    }
    if (type === REVEAL_REQUEST) {
      const target = first(selector);
      target?.scrollIntoView({ block: "nearest" });
      const answer: RevealAnswer = { type: REVEAL_ANSWER, id, found: target !== null };
      post(answer as unknown as AuditAnswer);
      return;
    }
    if (type === MEASURE_REQUEST) {
      // Two frames later, as the audit: a page that was resized has fitted its lines by then.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const answer: MeasureAnswer = {
            type: MEASURE_ANSWER,
            id,
            width: window.innerWidth,
            parts: (Array.isArray(selectors) ? selectors.slice(0, 20) : []).map((each) =>
              measured(first(each)),
            ),
          };
          post(answer as unknown as AuditAnswer);
        }),
      );
      return;
    }
    if (type !== AUDIT_REQUEST) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        post({
          type: AUDIT_ANSWER,
          id,
          view: view ?? "",
          lang: document.documentElement.lang,
          busy: document.querySelector('[aria-busy="true"]') !== null,
          width: window.innerWidth,
          height: window.innerHeight,
          visibility: document.visibilityState,
          ...audit(),
        });
      }),
    );
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}
