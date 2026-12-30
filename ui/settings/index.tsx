// The settings (docs/desktop.md section 14.4). The window draws the box around them (ui/App.tsx).
// Every change counts at once, so there is nothing to save and nothing to cancel.
import { useLayoutEffect, useRef, type ComponentType } from "react";
import { Icon, List, ListRow, type IconName } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { AboutPage } from "./about/index.tsx";
import { AgentsPage } from "./agents/index.tsx";
import { ComputersPage } from "./computers/index.tsx";
import { GeneralPage } from "./general/index.tsx";
import { usePage, type PageName } from "./page.ts";
import { RecordsPage } from "./records/index.tsx";
import { RulesPage } from "./rules/index.tsx";
import "./settings.css";

const PAGES = [
  { id: "general", icon: "tune", Page: GeneralPage },
  { id: "agents", icon: "plug", Page: AgentsPage },
  { id: "computers", icon: "laptop", Page: ComputersPage },
  { id: "rules", icon: "check", Page: RulesPage },
  { id: "data", icon: "disk", Page: RecordsPage },
  { id: "about", icon: "info", Page: AboutPage },
] as const satisfies readonly { id: PageName; icon: IconName; Page: ComponentType }[];

export default function Settings() {
  const page = usePage((state) => state.page);
  const { Page } = PAGES.find(({ id }) => id === page) ?? PAGES[0];
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The first time these pages are read after the dialog opened, and it has the focus itself.
    if (document.activeElement?.contains(box.current))
      box.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
  }, []);
  return (
    <div ref={box} className="settings">
      <nav>
        <List label={t("settings.pages")} className="settings-pages">
          {PAGES.map(({ id, icon }) => (
            <ListRow key={id} on={id === page} onOpen={() => usePage.setState({ page: id })}>
              <Icon name={icon} size={15} />
              {t(`settings.${id}`)}
            </ListRow>
          ))}
        </List>
      </nav>
      <section key={page} className="settings-page" aria-label={t(`settings.${page}`)}>
        <Page />
      </section>
    </div>
  );
}
