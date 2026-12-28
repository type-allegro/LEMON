// What Windows holds of a notification (docs/desktop.md section 10.5): its text, and what a click on
// it opens. Windows keeps both when the program ends, and starts it for a click. Pure.
import { callId } from "../life/arguments.ts";
import type { About, Notice } from "../life/notices.ts";

export interface Known {
  /** The App User Model ID, which an entry of the Start menu has too. */
  id: string;
  /** The class that Windows asks for when a notification is clicked. The entry has it too. */
  activator: string;
}

/** As the setup program writes it (setup/src/entry.rs). */
export const INSTALLED: Known = {
  id: "lemonade",
  activator: "{CC12FCAB-6BEC-42F8-A445-CF393B53E343}",
};
/** A program that runs from its sources. Electron writes its entry, and leaves the installed one. */
export const SOURCES: Known & { name: string } = {
  name: "LEMON from its sources",
  id: "lemonade.sources",
  activator: "{0B1385A7-CCFF-447A-8713-A6CF3168AA64}",
};

/** Windows takes 5 KB for a whole notification. */
const MOST = 20;
/** What XML has no way to write. */
const NEVER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu;
const WRITTEN: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
const written = (text: string): string =>
  text.replace(NEVER, "").replace(/[&<>"]/g, (mark) => WRITTEN[mark] ?? "");

export function toastOf(id: string, { title, body, about }: Notice): string {
  const kept = { ...about, requests: about.requests.slice(0, MOST) };
  const launch = new URLSearchParams({ id, about: JSON.stringify(kept) }).toString();
  const texts = [title, body].map((text) => `<text>${written(text)}</text>`).join("");
  return (
    `<toast launch="${written(launch)}"><visual>` +
    `<binding template="ToastGeneric">${texts}</binding></visual></toast>`
  );
}

const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 200;

/** What Windows hands over at a click. Null for a text that is not one of ours. */
export function clickedOf(launch: string): { id: string; about: About } | null {
  const words = new URLSearchParams(launch);
  const id = words.get("id");
  let about: unknown;
  try {
    about = JSON.parse(words.get("about") ?? "");
  } catch {
    return null;
  }
  if (!isId(id) || typeof about !== "object" || about === null) return null;
  const { project, call, requests } = about as Record<string, unknown>;
  return {
    id,
    about: {
      project: isId(project) ? project : null,
      call: callId(call),
      requests: Array.isArray(requests) ? requests.filter(isId).slice(0, MOST) : [],
    },
  };
}
