import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NOTHING, type About } from "../life/notices.ts";
import { INSTALLED, SOURCES, clickedOf, toastOf } from "./toast.ts";

const text = (value: string) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
/** What Windows reads: the texts, and what it hands over at a click. */
function read(xml: string) {
  const found =
    /^<toast launch="([^"<>]*)"><visual><binding template="ToastGeneric"><text>([^<>]*)<\/text><text>([^<>]*)<\/text><\/binding><\/visual><\/toast>$/.exec(
      xml,
    );
  if (!found) throw new Error(xml);
  const [, launch = "", title = "", body = ""] = found;
  return { launch: text(launch), title: text(title), body: text(body) };
}

const about: About = { project: "w-1", call: null, requests: ["a", "b"] };

describe("a notification of Windows", () => {
  it("keeps what a click opens", () => {
    const { launch, title, body } = read(
      toastOf("n-1", { title: "budget", body: "Run it", about }),
    );
    expect([title, body]).toEqual(["budget", "Run it"]);
    expect(clickedOf(launch)).toEqual({ id: "n-1", about });
    const call = "claude-code/11111111-2222-3333-4444-555555555555";
    const other = { project: "w-1", call, requests: [] };
    expect(clickedOf(read(toastOf("n-2", { title: "a", body: "b", about: other })).launch)).toEqual(
      {
        id: "n-2",
        about: other,
      },
    );
  });

  it("shows a command as it stands, but for what no file of XML can hold", () => {
    const body = `node -e "if (1 < 2 && 'a') print()" 한글 \u{1F34B}`;
    const broken = "\u001b[31m\u0000\ud83c\uffff";
    expect(read(toastOf("n", { title: "a & b", body: broken + body, about }))).toMatchObject({
      title: "a & b",
      body: "[31m" + body,
    });
  });

  it("is smaller than the 5 KB that Windows takes", () => {
    const id = "0123456789abcdef0123456789abcdef";
    const many = { project: id, call: null, requests: Array.from({ length: 500 }, () => id) };
    const xml = toastOf(id, { title: "한".repeat(60), body: "한".repeat(200), about: many });
    expect(new TextEncoder().encode(xml).length).toBeLessThan(5_000);
    expect(clickedOf(read(xml).launch)?.about.requests).toHaveLength(20);
  });

  it("opens nothing for a text that is not ours", () => {
    for (const launch of ["", "type=click", "id=n", "id=n&about=", "id=n&about=[", "about=%7B%7D"])
      expect(clickedOf(launch), launch).toBeNull();
    const odd = { project: 5, call: "../../x", requests: [1, "", "ok"] };
    const words = new URLSearchParams({ id: "n", about: JSON.stringify(odd) }).toString();
    expect(clickedOf(words)).toEqual({ id: "n", about: { ...NOTHING, requests: ["ok"] } });
  });
});

describe("what Windows knows the program by", () => {
  it("is what the setup program writes", () => {
    const entry = readFileSync(new URL("../../setup/src/entry.rs", import.meta.url), "utf8");
    const written = (name: string) => new RegExp(`${name}: &str = "([^"]+)"`).exec(entry)?.[1];
    expect(INSTALLED).toEqual({ id: written("APP_ID"), activator: written("ACTIVATOR") });
  });

  it("is another for a program that runs from its sources", () => {
    expect(SOURCES.id).not.toBe(INSTALLED.id);
    expect(SOURCES.activator).not.toBe(INSTALLED.activator);
  });
});
