import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShell } from "../../state/shell.ts";
import { empty } from "./empty.ts";
import { useEmptied } from "./emptied.ts";

let asked: { method: string; params: Record<string, unknown> }[];
/** Projects the host refuses, with its sentence. */
let refused: Record<string, string>;
let atOnce: number;
let most: number;

beforeEach(() => {
  asked = [];
  refused = {};
  atOnce = 0;
  most = 0;
  useShell.setState({ host: { state: "ready", version: "1" } });
  useEmptied.setState({ times: 0 });
  vi.stubGlobal("window", {
    lemonade: {
      call: async (method: string, params: Record<string, unknown>) => {
        asked.push({ method, params });
        most = Math.max(most, ++atOnce);
        await Promise.resolve();
        atOnce -= 1;
        const message = refused[String(params.project)];
        return message
          ? { ok: false, error: { kind: "refused", message, code: null } }
          : { ok: true, result: { bytes: 0, projects: [] } };
      },
    },
  });
});

describe("emptying records", () => {
  it("goes from one project to the next, each as a change of its own", async () => {
    expect(await empty(["a", "b", "c"])).toEqual([]);
    expect(asked.map(({ method, params }) => [method, params.project])).toEqual([
      ["app.empty", "a"],
      ["app.empty", "b"],
      ["app.empty", "c"],
    ]);
    expect(new Set(asked.map(({ params }) => params.change)).size).toBe(3);
    expect(most).toBe(1);
    expect(useEmptied.getState().times).toBe(1);
  });

  it("goes on after a refusal and tells it in the host's words", async () => {
    refused = { b: "Work still runs there." };
    expect(await empty(["a", "b", "c"])).toEqual([
      { project: "b", message: "Work still runs there." },
    ]);
    expect(asked).toHaveLength(3);
    expect(useEmptied.getState().times).toBe(1);
  });

  it("draws nothing again when nothing was emptied", async () => {
    refused = { a: "No." };
    await empty(["a"]);
    expect(useEmptied.getState().times).toBe(0);
  });
});
