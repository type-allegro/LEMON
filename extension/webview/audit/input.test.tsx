// @vitest-environment jsdom
// The input request of the e2e screenshots (docs/extension.md section 6.14 W15): a scene types a
// text into a field the way a person does, so that React sees it, on a page started in test mode
// for the screenshots, and on no other page.
import { act, useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INPUT_ANSWER, INPUT_REQUEST, answerAudits, type AuditResult } from ".";

const result: AuditResult = { texts: 0, ellipsis: 0, findings: [] };

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  cleanup();
});

const send = (data: unknown) =>
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  });

/** A controlled textarea and input, as the composer and the New Run form have them. */
function Fields({ seen }: { seen: string[] }) {
  const [text, setText] = useState("");
  const [line, setLine] = useState("kept");
  return (
    <>
      <textarea
        aria-label="Task"
        value={text}
        onChange={(event) => {
          seen.push(event.currentTarget.value);
          setText(event.currentTarget.value);
        }}
      />
      <input aria-label="Line" value={line} onChange={(event) => setLine(event.target.value)} />
      <p data-testid="shown">{text}</p>
      <button type="button">Not a field</button>
    </>
  );
}

describe("test.input", () => {
  beforeEach(() => {
    document.body.dataset.testAudit = "on";
  });

  it("sets the value of the first match so that React's onChange sees it, and says whether there was a field", () => {
    const answers: unknown[] = [];
    const seen: string[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "session",
      () => result,
    );
    render(<Fields seen={seen} />);
    send({ type: INPUT_REQUEST, id: "i1", selector: "textarea", value: "Accept dd.mm.yyyy" });
    send({ type: INPUT_REQUEST, id: "i2", selector: 'input[aria-label="Line"]', value: "" });
    send({ type: INPUT_REQUEST, id: "i3", selector: "button", value: "x" });
    send({ type: INPUT_REQUEST, id: "i4", selector: "#missing", value: "x" });
    send({ type: INPUT_REQUEST, id: "i5", selector: "((", value: "x" });
    send({ type: INPUT_REQUEST, id: "i6", selector: "textarea" });
    send({ type: INPUT_REQUEST, id: "i7", selector: "textarea", value: "x".repeat(20_001) });
    send({ type: INPUT_REQUEST, selector: "textarea", value: "no id" });
    expect(seen).toEqual(["Accept dd.mm.yyyy"]);
    expect(screen.getByTestId("shown").textContent).toBe("Accept dd.mm.yyyy");
    expect((screen.getByLabelText("Task") as HTMLTextAreaElement).value).toBe("Accept dd.mm.yyyy");
    expect((screen.getByLabelText("Line") as HTMLInputElement).value).toBe("");
    expect(answers).toEqual([
      { type: INPUT_ANSWER, id: "i1", found: true },
      { type: INPUT_ANSWER, id: "i2", found: true },
      { type: INPUT_ANSWER, id: "i3", found: false },
      { type: INPUT_ANSWER, id: "i4", found: false },
      { type: INPUT_ANSWER, id: "i5", found: false },
      { type: INPUT_ANSWER, id: "i6", found: false },
      { type: INPUT_ANSWER, id: "i7", found: false },
    ]);
  });

  it("chooses an option of a select as a person does, and no value it does not offer", () => {
    const answers: unknown[] = [];
    const seen: string[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "session",
      () => result,
    );
    render(
      <select aria-label="Host" defaultValue="local" onChange={(e) => seen.push(e.target.value)}>
        <option value="local">This computer</option>
        <option value="desktop">desktop</option>
      </select>,
    );
    send({ type: INPUT_REQUEST, id: "s1", selector: "select", value: "desktop" });
    send({ type: INPUT_REQUEST, id: "s2", selector: "select", value: "elsewhere" });
    expect(seen).toEqual(["desktop"]);
    expect(document.activeElement).toBe(screen.getByLabelText("Host"));
    expect((screen.getByLabelText("Host") as HTMLSelectElement).value).toBe("desktop");
    expect(answers).toEqual([
      { type: INPUT_ANSWER, id: "s1", found: true },
      { type: INPUT_ANSWER, id: "s2", found: false },
    ]);
  });

  it("types nothing and answers nothing on a page without the test marker, as every shipped page", () => {
    delete document.body.dataset.testAudit;
    const answers: unknown[] = [];
    const seen: string[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "session",
      () => result,
    );
    render(<Fields seen={seen} />);
    send({ type: INPUT_REQUEST, id: "i1", selector: "textarea", value: "typed" });
    expect(seen).toEqual([]);
    expect((screen.getByLabelText("Task") as HTMLTextAreaElement).value).toBe("");
    expect(answers).toEqual([]);
  });
});
