import { useEffect, useRef, type ReactNode } from "react";

export interface PageProps {
  title: string;
  /** It came by a button that is gone with its page, so the focus goes to the heading, which is read. */
  arrived: boolean;
  /** Beside the heading. */
  tools?: ReactNode;
  children: ReactNode;
  /** Above the buttons, in view however long the page is. */
  below?: ReactNode;
  /** The buttons at the bottom, at both ends. */
  left: ReactNode;
  right: ReactNode;
}

/** One question of the setup. */
export function Page({ title, arrived, tools, children, below, left, right }: PageProps) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (arrived) head.current?.focus();
  }, [arrived]);
  return (
    <section className="setup-box" data-region="" tabIndex={-1} aria-label={title}>
      <header>
        <h1 ref={head} tabIndex={-1}>
          {title}
        </h1>
        {tools}
      </header>
      <div className="setup-body">{children}</div>
      {below}
      <footer>
        <div>{left}</div>
        <div>{right}</div>
      </footer>
    </section>
  );
}
