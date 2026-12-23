// The verify command the New Run form starts with (docs/extension.md sections 14.4 and 14.7): the
// setting `lemon.run.verifyCommand` when set, else the command the host would detect in the
// workspace root (host/src/coderun/verify.rs `detect`, RN23), else none.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyCommand } from "./verify";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lemon-verify-"));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe("verifyCommand", () => {
  it("detects the command of section 14.4 in each kind of workspace, or none", () => {
    expect(verifyCommand(folder({ "package.json": '{"scripts":{"test":"vitest run"}}' }))).toBe(
      "npm test",
    );
    expect(verifyCommand(folder({ "package.json": '{"scripts":{"build":"tsc"}}' }))).toBe("");
    expect(verifyCommand(folder({ "package.json": '{"scripts":{"test":"  "}}' }))).toBe("");
    expect(verifyCommand(folder({ "package.json": "{ not json" }))).toBe("");
    expect(verifyCommand(folder({ "Cargo.toml": '[workspace]\nmembers = ["host"]\n' }))).toBe(
      "cargo test",
    );
    expect(verifyCommand(folder({ "pytest.ini": "[pytest]\n" }))).toBe("python -m pytest");
    expect(
      verifyCommand(
        folder({ "pyproject.toml": "[project]\nname='x'\n[tool.pytest.ini_options]\n" }),
      ),
    ).toBe("python -m pytest");
    expect(verifyCommand(folder({ "conftest.py": "" }))).toBe("python -m pytest");
    expect(verifyCommand(folder({ "pyproject.toml": "[project]\nname='x'\n" }))).toBe("");
    expect(verifyCommand(folder({ "go.mod": "module example.com/x\n" }))).toBe("go test ./...");
    expect(verifyCommand(folder({ "README.md": "hi\n" }))).toBe("");
    expect(verifyCommand(join(tmpdir(), "lemon-verify-missing-folder"))).toBe("");
  });

  it("takes the first that applies", () => {
    const both = folder({ "package.json": '{"scripts":{"test":"jest"}}', "go.mod": "module x\n" });
    expect(verifyCommand(both)).toBe("npm test");
    const scriptless = folder({ "package.json": "{}", "Cargo.toml": "[package]\n" });
    expect(verifyCommand(scriptless)).toBe("cargo test");
  });

  it("takes the setting first, trimmed; a blank setting does not count", () => {
    const go = folder({ "go.mod": "module x\n" });
    expect(verifyCommand(go, " make check ")).toBe("make check");
    expect(verifyCommand(go, "  ")).toBe("go test ./...");
    expect(verifyCommand(folder({}), "npm run verify")).toBe("npm run verify");
    expect(verifyCommand(null, "npm run verify")).toBe("npm run verify");
    expect(verifyCommand(null)).toBe("");
  });
});
