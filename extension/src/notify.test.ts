// The one way LEMON shows a notification (docs/extension.md section 6.7): a text VS Code would cut
// at the end of its one line has a button, and nothing else in the extension calls VS Code for it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { columns } from "./format";
import { notify, sayIn } from "./notify";

const shown = vi.hoisted(() => ({
  calls: [] as { kind: string; args: unknown[] }[],
  answer: undefined as string | undefined,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const show =
    (kind: string) =>
    async (...args: unknown[]) => {
      shown.calls.push({ kind, args });
      return shown.answer;
    };
  return {
    ...actual,
    window: {
      ...actual.window,
      showInformationMessage: show("info"),
      showWarningMessage: show("warning"),
      showErrorMessage: show("error"),
    },
  };
});

const catalog = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(join(process.cwd(), "extension/l10n/src", name), "utf8"));
const speak = (language: "en" | "ko") => {
  const words = catalog(`common.${language}.json`);
  sayIn({ t: (key) => words[key] ?? key });
};
const CUT =
  ".claude.json changed after Connect, so LEMON removed only its own entries and left the rest.";

beforeEach(() => {
  shown.calls = [];
  shown.answer = undefined;
  speak("en");
});

describe("notify", () => {
  it("gives a text of more than one line a button, so VS Code wraps it, in both languages", async () => {
    await notify.info(CUT);
    speak("ko");
    await notify.warning(
      "연결한 뒤 .claude.json이 바뀌어 LEMON 항목만 지우고 나머지는 두었습니다.",
    );
    expect(shown.calls.map((call) => [call.kind, call.args.slice(1)])).toEqual([
      ["info", ["OK"]],
      ["warning", ["확인"]],
    ]);
    expect(shown.calls[0]!.args[0]).toBe(CUT);
  });

  it("leaves a text that fits one line without a button", async () => {
    for (const text of ["The person's edits were left alone.", "연결된 데스크톱이 없습니다."]) {
      shown.calls = [];
      await notify.info(text);
      expect(shown.calls).toEqual([{ kind: "info", args: [text] }]);
    }
  });

  it("answers nothing for its own button, and the caller's button as pressed", async () => {
    shown.answer = "OK";
    expect(await notify.error(CUT)).toBeUndefined();
    shown.answer = "Copy";
    expect(await notify.info(CUT, "Copy")).toBe("Copy");
    expect(shown.calls.map((call) => call.args.slice(1))).toEqual([["OK"], ["Copy"]]);
  });

  it("adds nothing to a dialog, which wraps by itself", async () => {
    shown.answer = "Stop";
    expect(await notify.warning(CUT, { modal: true, detail: "It ends." }, "Stop")).toBe("Stop");
    await notify.info(CUT, { modal: true });
    expect(shown.calls.map((call) => call.args.slice(1))).toEqual([
      [{ modal: true, detail: "It ends." }, "Stop"],
      [{ modal: true }],
    ]);
  });

  it("breaks a wrapped Korean text at its spaces only, and leaves a dialog's text as it is", async () => {
    await notify.warning("네트워크 명령", "열기");
    await notify.warning("네트워크 명령", { modal: true }, "열기");
    expect(shown.calls.map((call) => call.args[0])).toEqual([
      "네\u2060트\u2060워\u2060크 명\u2060령",
      "네트워크 명령",
    ]);
  });

  it("counts a Korean character as two columns", () => {
    expect(columns("npm")).toBe(3);
    expect(columns("실행 요청")).toBe(9);
  });

  it("is the only file of the extension that asks VS Code for a notification", () => {
    const root = join(process.cwd(), "extension/src");
    const direct = readdirSync(root, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) =>
        /\bshow(Information|Warning|Error|\$\{\w+\})Message\b/.test(
          readFileSync(join(root, file), "utf8"),
        ),
      );
    expect(direct).toEqual(["notify.ts"]);
  });
});
