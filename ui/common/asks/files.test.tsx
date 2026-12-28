// @vitest-environment jsdom
// The files of a request (docs/desktop.md section 7.13).
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Files } from "./files.tsx";

afterEach(cleanup);

test("why a file was changed stands there as its agent wrote it, with the marks drawn", () => {
  const reason = "Adds `joinNames`, and **nothing** else.";
  for (const size of ["lite", "pro"] as const) {
    const files = [{ path: "src/names.mjs", added: 1, removed: 0, reason }];
    const { container } = render(<Files files={files} size={size} />);
    const [words, ...others] = container.querySelectorAll("small");
    expect(others).toEqual([]);
    expect(words?.innerHTML).toBe(
      "Adds <code>joinNames</code>, and <strong>nothing</strong> else.",
    );
    cleanup();
  }
});
