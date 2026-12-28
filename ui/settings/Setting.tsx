import type { ReactNode } from "react";

/** One line of a page: what it is, a sentence about it, and what changes it. */
export const Setting = ({
  name,
  note,
  children,
}: {
  name: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}) => (
  <div className="setting">
    <div>
      <b>{name}</b>
      {note && <p>{note}</p>}
    </div>
    {children}
  </div>
);

/** Why something was not done, in the words of the one who refused it. */
export const Refusal = ({ children }: { children: string | null }) => (
  <div role="alert">{children && <p className="settings-refusal">{children}</p>}</div>
);
