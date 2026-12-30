// @vitest-environment jsdom
// The card and the row of a request of a paired computer (docs/canvas-timeline.md section 15.1).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRequest } from "../../shared/app.ts";
import { setLanguage } from "../l10n/index.ts";
import { runCommand } from "../state/keys.ts";
import { useData } from "../state/data.ts";
import { project } from "../state/testing.ts";
import { useView } from "../state/view.ts";
import { asks, NAS, openPaired, REPO, there, type Paired } from "../where/testing.ts";
import { Elsewhere } from "./elsewhere.tsx";
import { Cards } from "./index.tsx";

const AWAY = /^nas is not connected now\. This is what it had at \d\d:\d\d\.$/;
/** For longer than the cards have to stand still before one can be answered. */
const still = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 450)));

let paired: Paired;
const all = () => useData.getState().requests;
const one = (id: string): AppRequest => all().find((request) => request.id === id)!;
const card = (id: string) =>
  document.querySelector<HTMLElement>(`.cd-card[data-request="${CSS.escape(id)}"]`)!;
const buttonsOf = (id: string) =>
  within(card(id))
    .queryAllByRole<HTMLButtonElement>("button")
    .map(({ textContent }) => textContent);
const asked = () => {
  const { method, computer, params } = paired.bridge.asked.at(-1)!;
  return [method, computer, params["approval"], params["decision"]];
};

beforeEach(async () => {
  setLanguage("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  paired = await openPaired({
    own: { requests: [asks("dep", { at: 10 })] },
    far: {
      projects: [project("far-one", { repo: REPO }), project("photos", { name: "photo-index" })],
      requests: [
        // The host there gives the same ID.
        asks("dep", { project: "far-one", at: 20 }),
        asks("thumb", { project: "photos", at: 30 }),
      ],
    },
  });
});
afterEach(() => {
  cleanup();
  paired.stop();
  vi.unstubAllGlobals();
});

describe("a card of a project that both computers have", () => {
  const Mine = () => {
    const requests = useData((data) => data.requests);
    return <Cards requests={requests.filter((r) => r.project === "one")} look="canvas" />;
  };

  it("has the computer beside the agent, and one of this computer has nothing", () => {
    render(<Mine />);
    expect(card("dep").querySelector(".where")).toBeNull();
    expect(card(there("dep")).querySelector(".cd-who .where")!.textContent).toBe("nas");
  });

  it("is answered at the host that asks, by the ID that host gave", async () => {
    render(<Mine />);
    await still();
    fireEvent.click(within(card(there("dep"))).getByRole("button", { name: /^Allow once/ }));
    expect(asked()).toEqual(["approval.decide", NAS.ref, "dep", "allow"]);
  });

  it("says where a rule is kept", async () => {
    render(<Mine />);
    await still();
    fireEvent.click(within(card(there("dep"))).getByRole("button", { name: /^Always/ }));
    expect(card(there("dep")).textContent).toContain("Requests in far-one on nas that match");
    expect(card(there("dep")).textContent).toContain("The rule is kept on nas.");
  });

  it("keeps its place without a button while its computer is away, and is live again by itself", async () => {
    render(<Mine />);
    await still();
    const [own, before] = [buttonsOf("dep"), buttonsOf(there("dep"))];
    // Only the first card has keys.
    expect(before).toHaveLength(own.length);
    await paired.leave();
    const away = card(there("dep"));
    expect(buttonsOf(there("dep"))).toEqual([]);
    expect(within(away).getByText(AWAY)).toBeTruthy();
    expect(away.textContent).toContain("npm run dep");
    expect(away.hasAttribute("data-away")).toBe(true);
    expect([...document.querySelectorAll(".cd-card")].indexOf(away)).toBe(1);
    // The card of this computer is as it was, and its keys are.
    expect(buttonsOf("dep")).toEqual(own);
    await paired.leave(false);
    await still();
    expect(buttonsOf(there("dep"))).toEqual(before);
    expect(within(card(there("dep"))).queryByText(AWAY)).toBeNull();
  });

  it("leaves the keys to the first card that can be answered", async () => {
    paired.stop();
    paired = await openPaired({
      own: { requests: [asks("dep", { at: 20 })] },
      far: { requests: [asks("older", { project: "far-one", at: 10 })] },
    });
    render(<Mine />);
    await still();
    expect(buttonsOf("dep")).not.toContain("DenyAlt D");
    await paired.leave();
    expect(buttonsOf("dep")).toContain("DenyAlt D");
  });
});

describe("a request of a project that only the other computer has", () => {
  const Line = ({ id }: { id: string }) => (
    <Elsewhere request={one(id)} look="timeline">
      {({ press, ref }) => (
        <button ref={ref} type="button" disabled={press === null} onClick={press ?? undefined}>
          The line
        </button>
      )}
    </Elsewhere>
  );
  const line = () => screen.queryByRole<HTMLButtonElement>("button", { name: "The line" });

  it("opens its card where its line stands, and stays in the project on screen", async () => {
    render(<Line id={there("thumb")} />);
    expect(document.querySelector(".cd-card")).toBeNull();
    fireEvent.click(line()!);
    expect(line()).toBeNull();
    expect(useView.getState().project).toBe("one");
    await still();
    fireEvent.click(within(card(there("thumb"))).getByRole("button", { name: /^Allow once/ }));
    expect(asked()).toEqual(["approval.decide", NAS.ref, "thumb", "allow"]);
  });

  it("goes back to its line, which has the focus then", () => {
    render(<Line id={there("thumb")} />);
    fireEvent.click(line()!);
    fireEvent.click(within(card(there("thumb"))).getByRole("button", { name: "Close" }));
    expect(document.querySelector(".cd-card")).toBeNull();
    expect(document.activeElement).toBe(line());
  });

  it("takes no key: they are for the cards of the project on screen", async () => {
    render(<Line id={there("thumb")} />);
    fireEvent.click(line()!);
    await still();
    expect(runCommand("allow")).toBe(false);
  });

  it("cannot be pressed while its computer is away, and an open card stays without buttons", async () => {
    render(<Line id={there("thumb")} />);
    await paired.leave();
    expect(line()!.disabled).toBe(true);
    await paired.leave(false);
    fireEvent.click(line()!);
    await paired.leave();
    expect(buttonsOf(there("thumb"))).toEqual([]);
    expect(within(card(there("thumb"))).getByText(AWAY)).toBeTruthy();
  });

  it("is a way to its project for one of this computer", async () => {
    paired.stop();
    cleanup();
    paired = await openPaired({
      own: {
        projects: [project("one", { repo: REPO }), project("two")],
        requests: [asks("mine", { project: "two" })],
      },
    });
    render(<Line id="mine" />);
    fireEvent.click(line()!);
    expect(useView.getState()).toMatchObject({ request: "mine" });
    expect(document.querySelector(".cd-card")).toBeNull();
  });
});
