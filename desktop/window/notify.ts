// The notifications of the system (docs/desktop.md section 10.5).
import { Notification } from "electron";
import { randomUUID } from "node:crypto";
import { NOTHING, type About, type Notice, type TakeBack } from "../life/notices.ts";
import { clickedOf, toastOf } from "./toast.ts";

type Open = (about: About) => void;

/** One that nobody holds is collected, and a click on it is lost. */
const held = new Set<Notification>();
const MOST = 50;

/** Windows can tell of one click twice: with the notification, and with `handleActivation`. */
const clicked = new Set<string>();
function click(id: string, about: About, open: Open): void {
  if (clicked.has(id)) return;
  clicked.add(id);
  open(about);
}

/** Answers how the notification is taken back. */
export function notify(notice: Notice, open: Open): TakeBack {
  if (!Notification.isSupported()) return () => undefined;
  const { title, body, about } = notice;
  const id = randomUUID();
  const toastXml = process.platform === "win32" ? { toastXml: toastOf(id, notice) } : {};
  const notification = new Notification({ id, title, body, ...toastXml });
  notification.on("click", () => click(id, about, open));
  held.add(notification);
  for (const oldest of held) if (held.size > MOST) held.delete(oldest);
  notification.show();
  return () => {
    held.delete(notification);
    notification.close();
  };
}

/**
 * Windows: takes the clicks on notifications that this run of the program does not hold, also on the
 * one it was started for.
 */
export function takeClicks(open: Open): void {
  Notification.handleActivation(({ arguments: launch }) => {
    const known = clickedOf(launch);
    if (known) click(known.id, known.about, open);
    else open(NOTHING);
  });
  // Windows asks for the class of the program at a click. It is there from this question on.
  Notification.isSupported();
}
