// The verify command a New Run form starts with (docs/extension.md sections 14.4 and 14.7), the one
// the host would take for the Run: the setting `lemon.run.verifyCommand` when it is set, else the
// first of `npm test`, `cargo test`, `python -m pytest` and `go test ./...` that applies to the
// workspace root, by the rules of host/src/coderun/verify.rs `detect`, else none (""). The form
// shows it and the person may change it for this Run.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function text(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A `test` script that is not blank in the root's `package.json`. */
function hasTestScript(root: string): boolean {
  const source = text(join(root, "package.json"));
  if (source === null) return false;
  try {
    const test = (JSON.parse(source) as { scripts?: { test?: unknown } } | null)?.scripts?.test;
    return typeof test === "string" && test.trim() !== "";
  } catch {
    return false;
  }
}

/**
 * The verify command of a workspace whose root is `root` on this computer; `root` null is a
 * workspace of another host, whose files are not here, so only the setting counts.
 */
export function verifyCommand(root: string | null, setting?: string | null): string {
  const chosen = typeof setting === "string" ? setting.trim() : "";
  if (chosen) return chosen;
  if (root === null || !existsSync(root)) return "";
  if (hasTestScript(root)) return "npm test";
  if (isFile(join(root, "Cargo.toml"))) return "cargo test";
  const pyproject = text(join(root, "pyproject.toml")) ?? "";
  if (
    isFile(join(root, "pytest.ini")) ||
    isFile(join(root, "conftest.py")) ||
    pyproject.split(/\r?\n/).some((line) => line.trimStart().startsWith("[tool.pytest"))
  )
    return "python -m pytest";
  if (isFile(join(root, "go.mod"))) return "go test ./...";
  return "";
}
