// The files of a request with their numbers and why each was changed.
import { useMemo } from "react";
import { Counts, tip } from "../../base/index.ts";
import type { Size } from "./frame.tsx";
import { shortNames } from "./names.ts";
import { Told } from "./words.tsx";

export interface FilesProps {
  files: readonly { path: string; added: number; removed: number; reason?: string | null }[];
  size: Size;
}

export function Files({ files, size }: FilesProps) {
  const names = useMemo(() => {
    const paths = files.map(({ path }) => path);
    return size === "lite" ? shortNames(paths) : paths;
  }, [files, size]);
  return (
    <ul className="asks-files">
      {files.map(({ path, added, removed, reason }, i) => (
        <li key={path}>
          <code {...(names[i] === path ? {} : tip(path))}>{names[i]}</code>
          <Counts added={added} removed={removed} />
          {reason && (
            <small>
              <Told>{reason}</Told>
            </small>
          )}
        </li>
      ))}
    </ul>
  );
}
