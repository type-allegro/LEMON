import { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useApp, useAppStore } from "../context";
import type { CodeFile } from "../store";
import { diffLines, diffStats, splitLines, unifiedText, type DiffLine } from "./diff";
import { codeFiles, fileOf } from "./files";

const marks = {
  add: { sign: "+", word: "Added" },
  remove: { sign: "-", word: "Removed" },
  same: { sign: "", word: "" },
} as const;

/**
 * The generated code of the open project, read only, in the mono font with line numbers. While a
 * proposal is previewed it shows what the proposal would change instead, line by line.
 * `tabs` shows the file tabs: the full width view leaves them to the center tab strip.
 */
export function CodeView({ tabs }: { tabs: boolean }) {
  const store = useAppStore();
  const evaluation = useApp((s) => s.project?.evaluation);
  const preview = useApp((s) => s.preview);
  const chosen = useApp((s) => s.layout.codeFile);
  const [copied, setCopied] = useState(false);
  const file = fileOf(chosen);

  const code = evaluation ? file.pick(evaluation) : "";
  const diff = useMemo<DiffLine[] | null>(
    () => (preview ? diffLines(file.pick(preview.before), file.pick(preview.after)) : null),
    [preview, file],
  );
  const stats = diff ? diffStats(diff) : null;
  const lines = useMemo(() => splitLines(code), [code]);

  async function copy() {
    const text = diff ? unifiedText(diff) : code;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      store
        .getState()
        .notify("warn", "Copy is not available here. Select the text and press Ctrl+C.");
    }
  }

  function arrows(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const at = codeFiles.findIndex((f) => f.id === chosen);
    const next =
      codeFiles[(at + (e.key === "ArrowRight" ? 1 : -1) + codeFiles.length) % codeFiles.length]!;
    store.getState().setCodeFile(next.id);
    requestAnimationFrame(() => document.getElementById("code-tab-" + next.id)?.focus());
  }

  return (
    <section className="code-view" aria-label="Generated code">
      <div className="code-head">
        {tabs && (
          <div className="code-tabs" role="tablist" aria-label="Generated files" onKeyDown={arrows}>
            {codeFiles.map((f) => (
              <button
                key={f.id}
                id={"code-tab-" + f.id}
                type="button"
                role="tab"
                className="tab mono"
                aria-selected={f.id === chosen}
                aria-controls="code-body"
                tabIndex={f.id === chosen ? 0 : -1}
                title={f.name + " (read only)"}
                onClick={() => store.getState().setCodeFile(f.id as CodeFile)}
              >
                <span className="clip">{f.name}</span>
              </button>
            ))}
          </div>
        )}
        {!tabs && <span className="code-name mono">{file.name} (read only)</span>}
        {stats && (
          <span className="preview-flag" role="status">
            Preview, not applied
            <span className="muted">
              {" "}
              {stats.added} {stats.added === 1 ? "line" : "lines"} added, {stats.removed} removed
            </span>
          </span>
        )}
        <div className="spacer" />
        <button
          type="button"
          className="button flat"
          disabled={!code && !diff}
          title={diff ? "Copy the diff as text" : "Copy " + file.name}
          onClick={() => void copy()}
        >
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
          <span>{copied ? "Copied" : diff ? "Copy diff" : "Copy"}</span>
        </button>
      </div>
      <div
        className="code-body mono"
        id="code-body"
        role={tabs ? "tabpanel" : "region"}
        aria-label={file.name + ", read only"}
        aria-labelledby={tabs ? "code-tab-" + chosen : undefined}
        tabIndex={0}
      >
        {!evaluation && <p className="empty-note">Open a project to see its generated code.</p>}
        {evaluation && !diff && !lines.length && (
          <p className="empty-note">There is no generated code yet.</p>
        )}
        {evaluation &&
          !diff &&
          lines.map((text, i) => (
            <div className="code-line" key={i}>
              <span className="no" aria-hidden>
                {i + 1}
              </span>
              <code>{text || " "}</code>
            </div>
          ))}
        {diff && !stats?.added && !stats?.removed && (
          <p className="empty-note">This proposal does not change {file.name}.</p>
        )}
        {diff?.map((line, i) => {
          const mark = marks[line.op];
          return (
            <div className={"code-line " + line.op} key={i}>
              <span className="no" aria-hidden>
                {line.before ?? ""}
              </span>
              <span className="no" aria-hidden>
                {line.after ?? ""}
              </span>
              <span
                className="sign"
                role={mark.word ? "img" : undefined}
                aria-label={mark.word || undefined}
              >
                {mark.sign || " "}
              </span>
              <code>{line.text || " "}</code>
            </div>
          );
        })}
      </div>
    </section>
  );
}
