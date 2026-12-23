// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

it("W11 exposes named links and controls and cycles focus through the four areas", async () => {
  const page = mountSession(windowFixture());
  const list = screen.getByRole("complementary", { name: "Sessions" });
  const composer = screen.getByRole("textbox");
  const context = screen.getByRole("complementary", { name: "Context" });
  list.focus();
  page.key("nextArea");
  expect(document.activeElement).toBe(screen.getByRole("main"));
  page.key("nextArea");
  expect(document.activeElement).toBe(composer);
  page.key("nextArea");
  await vi.waitFor(() => expect(document.activeElement).toBe(context));
  page.key("nextArea");
  await vi.waitFor(() => expect(document.activeElement).toBe(list));
  for (const control of screen.getAllByRole("button")) {
    expect(control.getAttribute("aria-label") || control.textContent?.trim()).toBeTruthy();
  }
});

/** What VS Code does as it brings a tab forward for its key: the page loses its focus. */
function takeFocus(): void {
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
  window.dispatchEvent(new Event("blur"));
}

it("W11 F6 goes on from the area that had the focus when VS Code took it for the key", async () => {
  const page = mountSession(windowFixture());
  const list = screen.getByRole("complementary", { name: "Sessions" });
  list.focus();
  for (const next of [
    screen.getByRole("main"),
    screen.getByRole("textbox"),
    screen.getByRole("complementary", { name: "Context" }),
    list,
  ]) {
    takeFocus();
    page.key("nextArea");
    await vi.waitFor(() => expect(document.activeElement).toBe(next));
  }
});

it("W11 the composer has its cursor back when VS Code brings the window forward", async () => {
  mountSession(windowFixture());
  const composer = screen.getByRole("textbox");
  composer.focus();
  takeFocus();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(document.activeElement).toBe(composer));
});
