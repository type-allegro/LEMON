// The programs LEMON is made of, read from the text of scripts/notices.mjs, which the package has
// as THIRD-PARTY-NOTICES.txt: before each entry a line of `=`, then `[kind] name version`, `License:`
// and the texts themselves.
import { NAME } from "../../base/product.ts";

export interface License {
  id: string;
  name: string;
  version: string;
  license: string;
  text: string;
}

const RULE = /^={78}$/m;
/** The heading of the next part ends the last entry of a part. */
const PART = /\n+Part \d+\. [^\n]*\s*$/;

function entryOf(block: string, id: string): License {
  const [first = "", ...rest] = block.replace(PART, "").trim().split("\n");
  const [, name = first, version = ""] = /^\[\w+\] (\S+) (\S+)$/.exec(first) ?? [];
  const license = /^License: (.*)$/.exec(rest[0] ?? "")?.[1] ?? "";
  const text = rest.slice(license === "" ? 0 : 1).join("\n");
  return { id, name, version, license, text: text.trim() };
}

export function licensesOf(text: string): License[] {
  const [before = "", ...blocks] = text.split(RULE);
  // A text of another form is still a license somebody has to be able to read.
  if (blocks.length === 0)
    return before.trim() === ""
      ? []
      : [{ id: "0", name: NAME, version: "", license: "", text: before.trim() }];
  return blocks.map((block, i) => entryOf(block, String(i)));
}

export function search(all: readonly License[], words: string): License[] {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter(({ name, version, license }) => {
    const said = `${name} ${version} ${license}`.toLowerCase();
    return wanted.every((word) => said.includes(word));
  });
}
