// The only addresses the window opens in the browser. Nothing a page or a project says is one.
import { INSTALL_PAGES } from "../agents/signin.ts";

const LINKS: ReadonlySet<string> = new Set(Object.values(INSTALL_PAGES));

export const mayOpen = (address: string): boolean => LINKS.has(address);
