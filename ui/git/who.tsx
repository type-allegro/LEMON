// Who commits, where git does not know it (`name` and `email` of `GitStatus` and `GitLook`).
import { useId } from "react";
import { isEnter, TextField } from "../base/Field.tsx";
import { holdsCtrl } from "../state/keys.ts";
import { t } from "../l10n/index.ts";
import { useTyped } from "../state/view.ts";

/** What git knows. Null for what it does not. */
interface Known {
  name: string | null;
  email: string | null;
}

/** `place` is the project or the folder: what is typed there is kept while the window is open. */
export function useWho(place: string, known: Known | null) {
  const [name, typeName] = useTyped(`git:name:${place}`);
  const [email, typeEmail] = useTyped(`git:email:${place}`);
  const isAsked = known !== null && (known.name === null || known.email === null);
  const own = { name: name.trim(), email: email.trim() };
  return {
    isAsked,
    /** What is still missing for a commit. */
    isMissing: isAsked && !((own.name || known.name) && (own.email || known.email)),
    /** What goes with the commit: only what git does not have. */
    given: {
      ...(isAsked && own.name !== "" && own.name !== known.name && { name: own.name }),
      ...(isAsked && own.email !== "" && own.email !== known.email && { email: own.email }),
    },
    fields: {
      name: { value: name || (known?.name ?? ""), onType: typeName },
      email: { value: email || (known?.email ?? ""), onType: typeEmail },
    },
  };
}

export type Who = ReturnType<typeof useWho>;

/** The two fields, with what becomes of them. Enter in one of them is a press of the button. */
export function WhoFields({ who, busy, onSend }: { who: Who; busy: boolean; onSend: () => void }) {
  const note = useId();
  const common = {
    readOnly: busy,
    maxLength: 200,
    "aria-describedby": note,
    onKeyDown: (event: React.KeyboardEvent) => {
      if (isEnter(event) && !holdsCtrl(event)) onSend();
    },
  };
  return (
    <div className="git-who">
      <TextField {...common} {...who.fields.name} label={t("git.who.name")} />
      <TextField {...common} {...who.fields.email} label={t("git.who.email")} />
      <p id={note}>{t("git.who")}</p>
    </div>
  );
}
