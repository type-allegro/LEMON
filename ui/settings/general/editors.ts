// The editors on this computer (`editors` of shared/bridge.ts). One can be installed at any time, so
// they are looked for whenever the page is opened.
import { useEffect, useState } from "react";
import type { Editor } from "../../../shared/bridge.ts";
import { act } from "../../bridge.ts";

/** Null until the answer is there. Without an answer the system's own program is left. */
export function useEditors(): readonly Editor[] | null {
  const [editors, setEditors] = useState<readonly Editor[] | null>(null);
  useEffect(() => {
    let here = true;
    void act({ do: "editors" }).then((reply) => {
      if (here) setEditors(reply.ok ? (reply.result ?? []) : []);
    });
    return () => {
      here = false;
    };
  }, []);
  return editors;
}
