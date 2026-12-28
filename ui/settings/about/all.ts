// Everything the license list shows: the programs of the package, and the fonts, whose texts come
// with them. The page may not read a file itself (docs/desktop.md section 9.2), so they are part of it.
import interText from "../../base/fonts/Inter-OFL.txt?raw";
import monoText from "../../base/fonts/JetBrainsMono-OFL.txt?raw";
import pretendardText from "../../base/fonts/Pretendard-OFL.txt?raw";
import serifText from "../../base/fonts/RobotoSerif-OFL.txt?raw";
import { licensesOf, type License } from "./licenses.ts";

const OFL = "OFL-1.1";
/** Inter and Roboto Serif drew the names of the two modes (ui/base/product.ts). */
const FONTS = [
  ["Pretendard", pretendardText],
  ["JetBrains Mono", monoText],
  ["Inter", interText],
  ["Roboto Serif", serifText],
] as const;

export const allLicenses = (programs: string): License[] => [
  ...FONTS.map(([name, text]) => ({ id: name, name, version: "", license: OFL, text })),
  ...licensesOf(programs),
];
