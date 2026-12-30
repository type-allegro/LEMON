// The page `Computers` of the settings (docs/desktop.md section 14.13): the paired computers, the two
// ways to pair, the projects two computers have and `Stay reachable`. The bridge of the tests answers: nothing here asks the network.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { computer } from "../../../ui/state/testing.ts";
import { openHarness } from "../harness.ts";
import {
  ADDRESSES,
  computersAt,
  farLog,
  letGo,
  LONG_COMPUTER,
  nowOf,
  offerNow,
  onPair,
  onYield,
  openProjects,
  openSettings,
  pairProjects,
  SELF,
  SETTINGS,
  tellComputers,
  tellPaired,
  WITH_REPOSITORIES,
} from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/**
 * Opens the page, runs the test, and expects no error and no request to the outside. `paired` and
 * `offer` get the view and say what the main process knows before the page is open.
 */
const atComputers = async ({ paired, offer, ...options }, run) => {
  const view = await harness.open({ address: "lite:ask", ...SETTINGS, ...options });
  try {
    await tellComputers(view, (await paired?.(view)) ?? [], (await offer?.(view)) ?? null);
    await openSettings(view, "computers");
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const five = async (view) => computersAt(await nowOf(view));
const dialog = (page) => page.getByRole("dialog");
const button = (page, name) => dialog(page).getByRole("button", { name, exact: true });
const group = (page, name) => dialog(page).getByRole("group", { name, exact: true });
const field = (page, name) => dialog(page).getByRole("textbox", { name, exact: true });
/** The rows of the paired computers. The names of the pages are a list of their own. */
const rowsOf = (page) => dialog(page).getByRole("region").getByRole("listitem");
const row = (page, name) => rowsOf(page).filter({ hasText: name });
const code = (page) => page.locator(".settings-code");
const isAt = (one) => one.evaluate((element) => element === document.activeElement);
const hasFocus = (one) =>
  one.evaluate(
    (element) =>
      new Promise((done, fail) => {
        const end = performance.now() + 2000;
        const look = () => {
          if (element === document.activeElement) done(true);
          else if (performance.now() > end)
            fail(new Error(`the focus is at ${document.activeElement?.outerHTML.slice(0, 200)}`));
          else setTimeout(look, 20);
        };
        look();
      }),
  );
/** The texts of the buttons in a part, as they are seen. */
const buttonsIn = (part) =>
  part.getByRole("button").evaluateAll((all) => all.map((one) => one.innerText));
const colourOf = (one) => one.evaluate((element) => getComputedStyle(element).color);
const flat = async (one) => (await one.innerText()).replace(/\s+/g, " ").trim();

/** Writes down what a screen reader hears without a press, as told.test.mjs does. */
const listen = (page) =>
  page.evaluate(() => {
    const live = "[aria-live=polite], [role=alert], [role=status]";
    window.heard = [];
    const last = new Map();
    const hear = () => {
      for (const region of document.querySelectorAll(live)) {
        const text = region.textContent.trim();
        if ((last.get(region) ?? "") === text) continue;
        last.set(region, text);
        if (text !== "")
          window.heard.push(`${region.matches("[role=alert]") ? "ALERT " : ""}${text}`);
      }
    };
    hear();
    window.heard = [];
    new MutationObserver(hear).observe(document.body, {
      ...{ subtree: true, childList: true, characterData: true },
    });
  });
const heard = (page, text) =>
  page.waitForFunction((wanted) => window.heard.includes(wanted), text, { timeout: 5000 });

const enter = async (page, address, typed) => {
  await button(page, "Enter a code").click();
  await field(page, "Address").fill(address);
  await field(page, "Code").fill(typed);
};

describe("the list", { concurrency: 4 }, () => {
  test("without a computer one sentence says how two are paired, above the two ways and the switch", () =>
    atComputers({}, async (_view, page) => {
      const region = dialog(page).getByRole("region", { name: "Computers" });
      assert.equal(
        await flat(group(page, "Paired computers")),
        "Two computers are paired when one shows an address and a code and you enter them on the other.",
      );
      assert.equal(await region.getByRole("listitem").count(), 0);
      assert.deepEqual(await buttonsIn(region), ["Add a computer", "Enter a code"]);
      const looks = await region.getByRole("button").evaluateAll((all) =>
        all.map((one) => {
          const { color, backgroundColor, borderColor, fontWeight, height } = getComputedStyle(one);
          return [color, backgroundColor, borderColor, fontWeight, height].join(" ");
        }),
      );
      assert.equal(looks[0], looks[1], "both ways have the same weight");
      assert.equal(await region.getByRole("switch").count(), 1);
    }));

  test("each row has its name, its state, its address and what can be done", () =>
    atComputers({ paired: five }, async (_view, page) => {
      const rows = await rowsOf(page).all();
      const texts = await Promise.all(rows.map(flat));
      assert.deepEqual(texts, [
        "macbook-air Connected Remove 100.64.1.11",
        "nas Away Last seen 13:51 Remove 100.64.1.12",
        "build-server Away Not seen yet Remove 100.64.1.13",
        "studio Refused Pair again Remove 192.168.0.14 It did not prove the key it was paired with.",
        `${LONG_COMPUTER} Away Last seen Dec 23, 12:31 Remove fd7a:115c:a1e0:ab12:4843:cd96:6258:b240`,
      ]);
      const face = await rows[0]
        .locator("code")
        .evaluate((one) => getComputedStyle(one).fontFamily);
      assert.match(face, /JetBrains Mono/);
      const why = await colourOf(page.getByText("It did not prove the key it was paired with."));
      assert.equal(await colourOf(page.getByText("Refused", { exact: true })), why);
      assert.notEqual(await colourOf(page.getByText("Connected", { exact: true })), why);
    }));

  test("a change of the main process is there at once, and a state is no news of a pairing", () =>
    atComputers({ paired: () => [computer("nas", 1)] }, async (view, page) => {
      await listen(page);
      await tellComputers(view, [computer("nas", 1, { state: "away" })]);
      await row(page, "nas").getByText("Last seen").waitFor();
      await page.waitForTimeout(200);
      assert.deepEqual(await page.evaluate(() => window.heard), []);
      await tellComputers(view, []);
      await page.getByText("Two computers are paired when").waitFor();
    }));
});

describe("`Add a computer`", { concurrency: 4 }, () => {
  const add = async (view, change) => {
    const offer = await offerNow(view, change);
    await onPair(view, "pairOffer", { tells: { computers: [], offer }, result: offer });
    await button(view.page, "Add a computer").click();
    await code(view.page).waitFor();
    return offer;
  };

  test("shows what to do there, one address, the code and the time, and nothing that copies", () =>
    atComputers({}, async (view, page) => {
      await add(view);
      assert.deepEqual(await view.acts("pairOffer"), [{ do: "pairOffer" }]);
      const part = group(page, "Add a computer");
      await part
        .getByText(
          "On the other computer, open the settings, go to “Computers” and press “Enter a code”.",
        )
        .waitFor();
      assert.equal(await code(page).innerText(), "K7QM 4XTR");
      assert.equal(await part.getByText("or", { exact: true }).count(), 0);
      assert.equal(await part.getByRole("timer").innerText(), "10:00 left");
      assert.deepEqual(await buttonsIn(part), ["Cancel"]);
      assert.equal(await button(page, "Enter a code").count(), 0);
      const { size, others, selects } = await part.evaluate((element) => {
        const sizeOf = (one) => parseFloat(getComputedStyle(one).fontSize);
        const shown = element.querySelector(".settings-code");
        const rest = [...element.querySelectorAll("*")].filter((one) => one !== shown);
        const { userSelect } = getComputedStyle(shown);
        return { size: sizeOf(shown), others: Math.max(...rest.map(sizeOf)), selects: userSelect };
      });
      assert.ok(size >= 2 * others, `${size} beside ${others}`);
      assert.equal(selects, "all");
      await code(page).click();
      assert.equal(await page.evaluate(() => String(getSelection())), "K7QM 4XTR");
    }));

  test("with three addresses the first is the one to type, and the others stand below it", () =>
    atComputers({}, async (view, page) => {
      await add(view, { addresses: ADDRESSES });
      const lines = await page.locator(".settings-pairs dd").first().locator("div").allInnerTexts();
      assert.deepEqual(lines, [ADDRESSES[0], `or ${ADDRESSES[1]}`, `or ${ADDRESSES[2]}`]);
    }));

  test("a screen reader comes to it, and reads the way, the address and the code letter by letter", () =>
    atComputers({}, async (view, page) => {
      await button(page, "Add a computer").focus();
      await add(view);
      const part = group(page, "Add a computer");
      await hasFocus(part);
      const session = await page.context().newCDPSession(page);
      const { root } = await session.send("DOM.getDocument", { depth: 0 });
      const { nodeId } = await session.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: ".settings-pairing",
      });
      const { nodes } = await session.send("Accessibility.getPartialAXTree", {
        nodeId,
        fetchRelatives: false,
      });
      const said = nodes[0].description.value;
      assert.match(said, /press “Enter a code”\./);
      assert.match(said, /100\.64\.1\.7:47110/);
      assert.match(said, /K 7 Q M 4 X T R/);
      assert.doesNotMatch(said, /K7QM|left/);
    }));

  test("the time counts down each second, waits at its end, and the part closes with the offer", () =>
    atComputers({}, async (view, page) => {
      const offer = await add(view);
      const says = (text) => page.getByRole("timer").filter({ hasText: text }).waitFor();
      for (const [left, text] of [
        [599_000, "9:59 left"],
        [598_000, "9:58 left"],
        [61_000, "1:01 left"],
        [1_000, "0:01 left"],
        [-3_000, "0:00 left"],
      ]) {
        await page.clock.setFixedTime(offer.until - left);
        await says(text);
      }
      assert.equal(await code(page).count(), 1, "the offer ends when the main process says so");
      await listen(page);
      await tellComputers(view, []);
      await code(page).waitFor({ state: "detached" });
      await heard(page, "The code is no longer valid.");
      // Nobody chose the button that stands there now.
      await hasFocus(group(page, "Pair a computer"));
      await add(view);
      assert.equal(await page.getByText("The code is no longer valid.").count(), 0);
    }));

  test("once it is used it closes, and the computer that joined is in the list and is told", () =>
    atComputers({}, async (view, page) => {
      await add(view);
      await listen(page);
      await tellComputers(view, [computer("macbook-air", 11)]);
      await row(page, "macbook-air").getByText("Connected").waitFor();
      await code(page).waitFor({ state: "detached" });
      await heard(page, "macbook-air is paired.");
      assert.equal(await page.getByText("The code is no longer valid.").count(), 0);
    }));

  test("it takes no focus from what the person does elsewhere on the page", () =>
    atComputers({ paired: () => [computer("nas", 1)] }, async (view, page) => {
      const offer = await offerNow(view);
      await onPair(view, "pairOffer", { result: offer });
      await button(page, "Add a computer").click();
      await code(page).waitFor();
      await button(page, "Remove nas").focus();
      await tellComputers(view, [computer("nas", 1), computer("studio", 2)]);
      await row(page, "studio").waitFor();
      await page.waitForTimeout(100);
      assert.ok(await isAt(button(page, "Remove nas")));
    }));

  test("a page that is opened while an offer stands shows it, also after another page", () =>
    atComputers({ offer: (view) => offerNow(view) }, async (view, page) => {
      await code(page).waitFor();
      assert.equal(await isAt(group(page, "Add a computer")), false);
      await button(page, "Rules").click();
      await code(page).waitFor({ state: "detached" });
      await button(page, "Computers").click();
      await code(page).waitFor();
      assert.deepEqual(await view.acts("pairOffer"), []);
      assert.deepEqual(await view.acts("pairCancel"), []);
    }));

  test("`Cancel` ends it and gives the focus back, and a refusal leaves it open", () =>
    atComputers({}, async (view, page) => {
      await add(view);
      await listen(page);
      await onPair(view, "pairCancel", { error: { message: "The host is busy." } });
      await button(page, "Cancel").click();
      await dialog(page).getByRole("alert").filter({ hasText: "The host is busy." }).waitFor();
      assert.equal(await code(page).count(), 1);
      // The newest answer is the last word.
      await onPair(view, "pairCancel", { tells: { computers: [], offer: null } });
      await button(page, "Cancel").press("Enter");
      await code(page).waitFor({ state: "detached" });
      await hasFocus(button(page, "Add a computer"));
      assert.equal(await page.getByText("The code is no longer valid.").count(), 0);
      assert.equal((await view.acts("pairCancel")).length, 2);
    }));

  test("an offer that is refused says why below the buttons, in the language of now", () =>
    atComputers({}, async (view, page) => {
      const error = { message: "as it came", code: "update.failed.get", args: {} };
      await onPair(view, "pairOffer", { error });
      await button(page, "Add a computer").click();
      const alert = group(page, "Pair a computer").getByRole("alert");
      await alert.filter({ hasText: /download/i }).waitFor();
      await view.send({ type: "look", language: "ko", dark: false });
      await dialog(page)
        .getByRole("alert")
        .filter({ hasText: /[가-힣]/ })
        .waitFor();
      assert.equal(await code(page).count(), 0);
    }));
});

describe("`Enter a code`", { concurrency: 4 }, () => {
  test("the code is read without case, blanks and `-`, is shown in capitals, and Enter is `Pair`", () =>
    atComputers({}, async (view, page) => {
      const joined = computer("nas", 1);
      await onPair(view, "pairJoin", {
        ...{ tells: { computers: [joined], offer: null }, result: joined },
      });
      await listen(page);
      await button(page, "Enter a code").click();
      await hasFocus(field(page, "Address"));
      await page.keyboard.type(` ${ADDRESSES[0]} `);
      await page.keyboard.press("Enter");
      await hasFocus(field(page, "Code"));
      assert.deepEqual(await view.acts("pairJoin"), [], "nothing is asked without a code");
      await page.keyboard.type("k7 qm-4xtr");
      const shown = await field(page, "Code").evaluate(
        (one) => getComputedStyle(one).textTransform,
      );
      assert.equal(shown, "uppercase");
      await page.keyboard.press("Enter");
      await row(page, "nas").waitFor();
      assert.deepEqual(await view.acts("pairJoin"), [
        { do: "pairJoin", address: ADDRESSES[0], code: "K7QM4XTR" },
      ]);
      await heard(page, "nas is paired.");
      assert.equal(await field(page, "Code").count(), 0);
      await hasFocus(group(page, "Pair a computer"));
      assert.equal(await rowsOf(page).count(), 1);
    }));

  test("the computer of the answer is in the list also when no event came yet", () =>
    atComputers({}, async (view, page) => {
      await onPair(view, "pairJoin", { result: computer("nas", 1, { state: "away", seen: null }) });
      await enter(page, ADDRESSES[0], "K7QM4XTR");
      await button(page, "Pair").click();
      await row(page, "nas").getByText("Not seen yet").waitFor();
    }));

  test("each refusal stands below the fields as it came, and what was typed stays", () =>
    atComputers({}, async (view, page) => {
      await enter(page, ADDRESSES[0], "k7qm 4xtr");
      await listen(page);
      const alert = group(page, "Enter a code").getByRole("alert");
      const REFUSALS = [
        "The code is not the one that computer shows.",
        "The offer of that computer has ended.",
        "Nothing answers at 100.64.1.7:47110.",
        "That computer speaks another version of LEMON.",
      ];
      for (const [i, message] of REFUSALS.entries()) {
        await onPair(view, "pairJoin", { error: { message } });
        // The answers that were put there before are asked first, so the newest one is the last word.
        await field(page, "Code").press("Enter");
        await alert.filter({ hasText: message }).waitFor();
        await heard(page, `ALERT ${message}`);
        assert.equal(await field(page, "Address").inputValue(), ADDRESSES[0]);
        assert.equal(await field(page, "Code").inputValue(), "k7qm 4xtr");
        await hasFocus(field(page, "Code"));
        assert.equal((await view.acts("pairJoin")).length, i + 1);
      }
      const below = await alert.boundingBox();
      const above = await field(page, "Code").boundingBox();
      const buttons = await button(page, "Pair").boundingBox();
      assert.ok(above.y + above.height <= below.y && below.y + below.height <= buttons.y);
    }));

  test("a code that cannot be one is not asked: a wrong one costs a try", () =>
    atComputers({}, async (view, page) => {
      await enter(page, ADDRESSES[0], "k7qm-4xt");
      await button(page, "Pair").click();
      const alert = group(page, "Enter a code").getByRole("alert");
      await alert.filter({ hasText: "A code has eight letters and digits." }).waitFor();
      await hasFocus(field(page, "Code"));
      await page.keyboard.press("End");
      await page.keyboard.type("r");
      assert.equal(await alert.innerText(), "");
      assert.deepEqual(await view.acts("pairJoin"), []);
    }));

  test("while it waits the fields are off and the button says so, also after another page", () =>
    atComputers({}, async (view, page) => {
      const joined = computer("nas", 1);
      await onPair(view, "pairJoin", {
        ...{ waits: true, result: joined, tells: { computers: [joined], offer: null } },
      });
      await enter(page, ADDRESSES[0], "K7QM4XTR");
      await field(page, "Code").press("Enter");
      const waits = async () => {
        await button(page, "Pairing…").waitFor();
        assert.equal(await field(page, "Address").isDisabled(), true);
        assert.equal(await field(page, "Code").isDisabled(), true);
        assert.equal(await button(page, "Cancel").isDisabled(), true);
        assert.equal(await field(page, "Code").inputValue(), "K7QM4XTR");
      };
      await waits();
      await hasFocus(button(page, "Pairing…"));
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      assert.equal(await dialog(page).count(), 1, "Escape is `Cancel`, which is off");
      await waits();
      await button(page, "About").click();
      await button(page, "Pairing…").waitFor({ state: "detached" });
      await button(page, "Computers").click();
      await waits();
      assert.equal((await view.acts("pairJoin")).length, 1);
      await letGo(view);
      await row(page, "nas").waitFor();
      assert.equal(await field(page, "Code").count(), 0);
    }));

  test("Escape and `Cancel` close the form alone, and the next one is empty", () =>
    atComputers({}, async (view, page) => {
      for (const close of [
        () => field(page, "Code").press("Escape"),
        () => button(page, "Pair").press("Escape"),
        () => button(page, "Cancel").click(),
      ]) {
        await enter(page, ADDRESSES[0], "K7QM");
        await close();
        await field(page, "Code").waitFor({ state: "detached" });
        assert.equal(await dialog(page).count(), 1);
        await hasFocus(button(page, "Enter a code"));
      }
      await button(page, "Enter a code").click();
      assert.equal(await field(page, "Address").inputValue(), "");
      assert.equal(await field(page, "Code").inputValue(), "");
      assert.deepEqual(await view.acts("pairJoin"), []);
    }));

  test("Enter and Escape of an input method do neither", () =>
    atComputers({}, async (view, page) => {
      await enter(page, ADDRESSES[0], "K7QM4XTR");
      await field(page, "Code").evaluate((one) => {
        for (const key of ["Enter", "Escape"])
          one.dispatchEvent(
            new KeyboardEvent("keydown", {
              ...{ key, code: key, keyCode: 229, bubbles: true, cancelable: true },
            }),
          );
      });
      await page.waitForTimeout(100);
      assert.equal(await field(page, "Code").inputValue(), "K7QM4XTR");
      assert.deepEqual(await view.acts("pairJoin"), []);
    }));

  test("Escape over an open offer closes the settings, and the offer stands", () =>
    atComputers({ offer: (view) => offerNow(view) }, async (view, page) => {
      await button(page, "Cancel").focus();
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      assert.deepEqual(await view.acts("pairCancel"), []);
    }));
});

describe("`Pair again`", { concurrency: 4 }, () => {
  const STUDIO = "h-0000000000000014";

  test("leads to the same two ways, and `Cancel` goes back to its button", () =>
    atComputers({ paired: five }, async (_view, page) => {
      await button(page, "Pair studio again").click();
      const part = group(page, "Pair studio again");
      await hasFocus(part);
      await part.getByText("The new pairing takes the place of the old one.").waitFor();
      assert.deepEqual(await buttonsIn(part), ["Add a computer", "Enter a code", "Cancel"]);
      await part.getByRole("button", { name: "Cancel" }).click();
      await group(page, "Pair a computer").waitFor();
      await hasFocus(button(page, "Pair studio again"));
    }));

  test("the offer names the place it takes, and no other pairing begins meanwhile", () =>
    atComputers({ paired: five }, async (view, page) => {
      const offer = await offerNow(view);
      await onPair(view, "pairOffer", { result: offer });
      await button(page, "Pair studio again").click();
      await button(page, "Add a computer").click();
      await code(page).waitFor();
      assert.deepEqual(await view.acts("pairOffer"), [{ do: "pairOffer", replace: STUDIO }]);
      assert.equal(await group(page, "Pair studio again").count(), 1);
      const again = button(page, "Pair studio again");
      assert.equal(await again.isDisabled(), true);
      assert.equal(await again.getAttribute("aria-description"), "Another pairing is open below.");
      // It joined with a new key, in the place of the old one.
      await listen(page);
      const others = (await five(view)).filter(({ name }) => name !== "studio");
      await tellComputers(view, [...others, computer("studio", 21)]);
      await heard(page, "studio is paired.");
      await row(page, "studio").getByText("Connected").waitFor();
    }));

  test("a code that is typed takes the place too, and the old row goes", () =>
    atComputers({ paired: five }, async (view, page) => {
      await onPair(view, "pairJoin", { result: computer("studio", 21) });
      await button(page, "Pair studio again").click();
      await enter(page, ADDRESSES[0], "K7QM4XTR");
      await button(page, "Pair").click();
      await row(page, "studio").getByText("Connected").waitFor();
      assert.deepEqual(await view.acts("pairJoin"), [
        { do: "pairJoin", address: ADDRESSES[0], code: "K7QM4XTR", replace: STUDIO },
      ]);
      assert.equal(await row(page, "studio").count(), 1);
    }));

  test("what comes after it takes no place", () =>
    atComputers({ paired: five }, async (view, page) => {
      await onPair(view, "pairOffer", { result: await offerNow(view) });
      await button(page, "Pair studio again").click();
      await group(page, "Pair studio again").getByRole("button", { name: "Cancel" }).click();
      await button(page, "Add a computer").click();
      await code(page).waitFor();
      assert.deepEqual(await view.acts("pairOffer"), [{ do: "pairOffer" }]);
    }));
});

describe("`Remove`", { concurrency: 4 }, () => {
  const question = (page) => group(page, "Remove nas?");

  test("its question stands in the row, and says that the other computer keeps this one", () =>
    atComputers({ paired: five }, async (view, page) => {
      const plain = await colourOf(button(page, "Remove nas"));
      await button(page, "Remove nas").click();
      await hasFocus(question(page));
      assert.equal(await row(page, "100.64.1.12").getByRole("group").count(), 1);
      await question(page)
        .getByText("The other computer keeps this one until you remove it there too.")
        .waitFor();
      assert.deepEqual(await buttonsIn(question(page)), ["Cancel", "Remove"]);
      const remove = question(page).getByRole("button", { name: "Remove" });
      assert.notEqual(await colourOf(remove), plain, "the only red button");
      assert.equal(await dialog(page).count(), 1, "no dialog opens for it");
      await question(page).getByRole("button", { name: "Cancel" }).click();
      await question(page).waitFor({ state: "detached" });
      await hasFocus(button(page, "Remove nas"));
      assert.deepEqual(await view.acts("pairRemove"), []);
    }));

  test("the row goes when it is removed, and the focus goes to the list", () =>
    atComputers({ paired: five }, async (view, page) => {
      await onPair(view, "pairRemove", { waits: true });
      await listen(page);
      await button(page, "Remove nas").press("Enter");
      await question(page).getByRole("button", { name: "Remove" }).press("Enter");
      const going = question(page).getByRole("button", { name: "Removing…" });
      await hasFocus(going);
      await page.keyboard.press("Enter");
      assert.equal(await question(page).getByRole("button", { name: "Cancel" }).isDisabled(), true);
      assert.deepEqual(await view.acts("pairRemove"), [
        { do: "pairRemove", ref: "h-0000000000000012" },
      ]);
      await letGo(view);
      await row(page, "100.64.1.12").waitFor({ state: "detached" });
      await heard(page, "nas is removed.");
      await hasFocus(group(page, "Paired computers"));
      assert.equal(await rowsOf(page).count(), 4);
    }));

  test("a refusal stands in the question, and the computer stays", () =>
    atComputers({ paired: five }, async (view, page) => {
      await onPair(view, "pairRemove", { error: { message: "The file is in use." } });
      await button(page, "Remove nas").click();
      await question(page).getByRole("button", { name: "Remove" }).click();
      await question(page).getByRole("alert").filter({ hasText: "The file is in use." }).waitFor();
      assert.equal(
        await question(page).getByRole("button", { name: "Remove" }).isDisabled(),
        false,
      );
      assert.equal(await rowsOf(page).count(), 5);
    }));
});

describe("the page", { concurrency: 4 }, () => {
  test("`Stay reachable` is off at first and counts at once", () =>
    atComputers({}, async (view, page) => {
      const turn = dialog(page).getByRole("switch", { name: "Stay reachable" });
      assert.equal(await turn.isChecked(), false);
      await page
        .getByText("LEMON’s host starts when you sign in, without a window, and the paired")
        .waitFor();
      await turn.click();
      assert.equal(await turn.isChecked(), true);
      await turn.press("Space");
      const changes = (await view.acts("settings")).map(({ change }) => change);
      assert.deepEqual(changes, [{ reachable: true }, { reachable: false }]);
    }));

  test("while the host is away nothing can be pressed that needs it", () =>
    atComputers({ paired: five }, async (view, page) => {
      await view.send({ type: "host", host: { state: "away" } });
      const names = ["Add a computer", "Enter a code", "Pair studio again", "Remove nas"];
      for (const name of names) {
        await page.waitForFunction(
          (wanted) =>
            [...document.querySelectorAll("[role=dialog] button")].some(
              (one) => (one.ariaLabel ?? one.textContent) === wanted && one.disabled,
            ),
          name,
        );
      }
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await button(page, "Enter a code").click();
      await field(page, "Address").waitFor();
    }));

  test("the keyboard alone opens an offer, cancels it, and enters a code", () =>
    atComputers({}, async (view, page) => {
      const joined = computer("nas", 1);
      await onPair(view, "pairOffer", { result: await offerNow(view) });
      await onPair(view, "pairJoin", { result: joined });
      await button(page, "Computers").focus();
      await page.keyboard.press("Tab");
      await hasFocus(button(page, "Add a computer"));
      await page.keyboard.press("Enter");
      await hasFocus(group(page, "Add a computer"));
      await page.keyboard.press("Tab");
      await hasFocus(button(page, "Cancel"));
      await page.keyboard.press("Enter");
      await hasFocus(button(page, "Add a computer"));
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await hasFocus(field(page, "Address"));
      await page.keyboard.type(ADDRESSES[0]);
      await page.keyboard.press("Tab");
      await page.keyboard.type("k7qm4xtr");
      await page.keyboard.press("Tab");
      await hasFocus(button(page, "Pair"));
      await page.keyboard.press("Enter");
      await row(page, "nas").waitFor();
    }));

  test("Korean says the same", () =>
    atComputers(
      { language: "ko", paired: async (view) => computersAt(await nowOf(view), "ko") },
      async (view, page) => {
        const texts = await Promise.all((await rowsOf(page).all()).map(flat));
        assert.equal(texts[0], "macbook-air 연결됨 제거 100.64.1.11");
        assert.equal(texts[1], "nas 연결 안 됨 마지막 연결 13:51 제거 100.64.1.12");
        assert.equal(texts[2], "build-server 연결 안 됨 연결 기록 없음 제거 100.64.1.13");
        await listen(page);
        await onPair(view, "pairOffer", { result: await offerNow(view, { addresses: ADDRESSES }) });
        await button(page, "studio 다시 페어링").click();
        await group(page, "studio 다시 페어링").waitFor();
        await button(page, "컴퓨터 추가").click();
        await page
          .getByText("다른 컴퓨터에서 설정의 “컴퓨터”를 열고 “코드 입력”을 누르세요.")
          .waitFor();
        await page.getByText(`또는 ${ADDRESSES[1]}`).waitFor();
        await page.getByText("10:00 남음").waitFor();
        await tellComputers(view, [computer("nas", 12), computer("맥북", 21)]);
        await heard(page, "맥북과 페어링했습니다.");
        await button(page, "nas 제거").click();
        await group(page, "nas를 제거할까요?").waitFor();
        await dialog(page).getByRole("switch", { name: "항상 연결 가능" }).waitFor();
      },
    ));
});

describe("the projects that two computers have", { concurrency: 4 }, () => {
  /** Opens the page with `pairProjects`, and expects no error and no request to the outside. */
  const atProjects = async (options, run) => {
    const view = await harness.open({ address: "lite:ask", ...WITH_REPOSITORIES, ...options });
    try {
      const computers = await openProjects(view);
      await run(view, view.page, computers);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
  const part = (page) => page.locator(".settings-projects");
  /** The rows of the projects, and in one of them the lines of the computers. */
  const projectRow = (page, name) => part(page).locator(":scope > ul > li", { hasText: name });
  const line = (page, name, computer) =>
    projectRow(page, name).locator("li", { hasText: computer });
  const inLine = (one, name) => one.getByRole("button", { name, exact: true });
  const yields = async (view) =>
    (await farLog(view))
      .filter(({ method }) => method === "plan.yield")
      .map(({ computer, params: { project, to } }) => ({ computer, project, to }));

  test("are not there without a paired computer, and one line says what makes a project one", () =>
    atComputers(WITH_REPOSITORIES, async (view, page) => {
      assert.equal(await part(page).count(), 0);
      await tellPaired(view, await five(view));
      await part(page).waitFor();
      assert.equal(await part(page).locator(":scope > ul > li").count(), 3);
      assert.equal(
        await flat(line(page, "expense-cli", "studio")),
        "Nothing was read from studio yet.",
      );
      await tellPaired(view, []);
      await part(page).waitFor({ state: "detached" });
    }));

  for (const [language, none] of [
    [
      "en",
      "Projects The same repository on two computers is one project. No project of this computer has a repository.",
    ],
    [
      "ko",
      "프로젝트 두 컴퓨터에 같은 저장소가 있으면 하나의 프로젝트입니다. 이 컴퓨터의 프로젝트에는 저장소가 없습니다.",
    ],
  ])
    test(`say so when no project here has a repository, ${language}`, () =>
      atComputers({ language, paired: five }, async (_view, page) => {
        assert.equal(await flat(part(page)), none);
      }));

  const long = LONG_COMPUTER;
  for (const [language, expected] of [
    [
      "en",
      [
        [
          "expense-cli",
          "Also on macbook-air Both computers have a plan. Keep the plan of this computer Keep the plan of macbook-air",
          "Nothing was read from build-server yet.",
          `Also on ${long} Both computers have a plan. Keep the plan of this computer Keep the plan of ${long}`,
        ],
        [
          "notes-api",
          "macbook-air has not opened this repository. Its conversations show here once the folder was opened in LEMON there or LEMON was called from a conversation in it.",
          "Nothing was read from build-server yet.",
          `${long} has not opened this repository. Its conversations show here once the folder was opened in LEMON there or LEMON was called from a conversation in it.`,
        ],
        [
          "shop-web",
          "Also on macbook-air The plan is on macbook-air.",
          "Nothing was read from build-server yet.",
          `${long} has not opened this repository. Its conversations show here once the folder was opened in LEMON there or LEMON was called from a conversation in it.`,
        ],
      ],
    ],
    [
      "ko",
      [
        [
          "expense-cli",
          "macbook-air에도 있음 두 컴퓨터에 모두 계획이 있습니다. 이 컴퓨터의 계획 유지 macbook-air의 계획 유지",
          "build-server에서 아직 읽은 내용이 없습니다.",
          `${long}에도 있음 두 컴퓨터에 모두 계획이 있습니다. 이 컴퓨터의 계획 유지 ${long}의 계획 유지`,
        ],
        [
          "notes-api",
          "macbook-air에서는 이 저장소를 연 적이 없습니다. 그 컴퓨터의 LEMON에서 폴더를 열거나 그 폴더의 대화에서 LEMON을 호출하면 그 대화가 여기에 표시됩니다.",
          "build-server에서 아직 읽은 내용이 없습니다.",
          `${long}에서는 이 저장소를 연 적이 없습니다. 그 컴퓨터의 LEMON에서 폴더를 열거나 그 폴더의 대화에서 LEMON을 호출하면 그 대화가 여기에 표시됩니다.`,
        ],
        [
          "shop-web",
          "macbook-air에도 있음 계획은 macbook-air에 있습니다.",
          "build-server에서 아직 읽은 내용이 없습니다.",
          `${long}에서는 이 저장소를 연 적이 없습니다. 그 컴퓨터의 LEMON에서 폴더를 열거나 그 폴더의 대화에서 LEMON을 호출하면 그 대화가 여기에 표시됩니다.`,
        ],
      ],
    ],
  ])
    test(`say for each computer what it has and where the plan is, ${language}`, () =>
      atProjects({ language }, async (_view, page) => {
        const rows = await part(page).locator(":scope > ul > li").all();
        const texts = [];
        for (const one of rows) {
          const lines = await one.locator("li").all();
          texts.push([await flat(one.locator("header")), ...(await Promise.all(lines.map(flat)))]);
        }
        assert.deepEqual(texts, expected);
      }));

  test("have two buttons of the same weight, and nothing red or filled", () =>
    atProjects({}, async (_view, page) => {
      const looks = await line(page, "expense-cli", "macbook-air")
        .getByRole("button")
        .evaluateAll((all) =>
          all.map((one) => {
            const { color, backgroundColor, borderColor, fontWeight, height } =
              getComputedStyle(one);
            return [color, backgroundColor, borderColor, fontWeight, height].join(" ");
          }),
        );
      assert.equal(looks.length, 2);
      assert.equal(looks[0], looks[1]);
    }));

  test("ask which plan is kept, and Cancel changes nothing and gives the focus back", () =>
    atProjects({}, async (view, page) => {
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of macbook-air").click();
      const question = at.getByRole("group", { name: "Keep the plan of macbook-air?" });
      await hasFocus(question);
      const { title } = await page.evaluate(() => window.harness.sample.plans["w-expense-cli"]);
      assert.equal(
        await flat(question),
        `Keep the plan of macbook-air? “Add a monthly report” becomes the plan of both computers. “${title}” is kept as replaced, and the conversations of this computer report to macbook-air from then on. Cancel Keep`,
      );
      await inLine(at, "Cancel").click();
      await hasFocus(inLine(at, "Keep the plan of macbook-air"));
      assert.deepEqual(await yields(view), []);
    }));

  test("keep the plan here: the other host gives way to this computer, and the line says so", () =>
    atProjects({}, async (view, page, [air]) => {
      await listen(page);
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of this computer").click();
      await inLine(at, "Keep").click();
      await at.getByText("The plan is on this computer.").waitFor();
      assert.deepEqual(await yields(view), [
        { computer: air.ref, project: "w-expense-cli", to: SELF },
      ]);
      assert.equal(await at.getByRole("button").count(), 0);
      await hasFocus(at);
      // What a screen reader says of the line that has the focus now.
      const name = /^Also on\s+macbook-air\s+The plan is on this computer\.$/;
      assert.equal(await part(page).getByRole("listitem", { name }).count(), 1);
      await heard(page, "The plan of this computer is kept.");
      // The other computer still has one of its own.
      assert.equal(await line(page, "expense-cli", long).getByRole("button").count(), 2);
    }));

  test("keep the plan there: this host gives way to that computer", () =>
    atProjects({}, async (view, page, [air]) => {
      await listen(page);
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of macbook-air").click();
      await inLine(at, "Keep").click();
      await at.getByText("The plan is on macbook-air.").waitFor();
      const to = { computer: air.ref, name: "macbook-air" };
      assert.deepEqual(await yields(view), [{ computer: null, project: "w-expense-cli", to }]);
      await hasFocus(at);
      await heard(page, "The plan of macbook-air is kept.");
    }));

  test("show a refusal in the row, in the words of the host, and it can be tried again", () =>
    atProjects({}, async (view, page) => {
      const refuses = "This computer is not paired with laptop.";
      await onYield(view, { refuses });
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of this computer").click();
      await inLine(at, "Keep").click();
      await at.getByRole("alert").getByText(refuses).waitFor();
      assert.equal(await inLine(at, "Keep").isEnabled(), true);
      await onYield(view, { refuses: null });
      await inLine(at, "Keep").click();
      await at.getByText("The plan is on this computer.").waitFor();
      assert.equal(await page.getByText(refuses).count(), 0);
    }));

  test("are answered with the keys alone", () =>
    atProjects({}, async (view, page) => {
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of this computer").focus();
      await page.keyboard.press("Tab");
      await hasFocus(inLine(at, "Keep the plan of macbook-air"));
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Enter");
      await hasFocus(at.getByRole("group"));
      await page.keyboard.press("Tab");
      await hasFocus(inLine(at, "Cancel"));
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await at.getByText("The plan is on this computer.").waitFor();
      await hasFocus(at);
      assert.equal((await yields(view)).length, 1);
    }));

  test("wait while the other host works, and nothing is pressed twice", () =>
    atProjects({}, async (view, page) => {
      await onYield(view, { waits: true });
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of this computer").click();
      await inLine(at, "Keep").click();
      await at.getByText("Keeping…").waitFor();
      assert.equal(await inLine(at, "Cancel").isEnabled(), false);
      for (const one of await line(page, "expense-cli", long).getByRole("button").all())
        assert.equal(await one.isEnabled(), false);
      await letGo(view);
      await at.getByText("The plan is on this computer.").waitFor();
      assert.equal((await yields(view)).length, 1);
    }));

  test("go on while another page is open, and a refusal stands there on the way back", () =>
    atProjects({}, async (view, page) => {
      const refuses = "This computer is not paired with laptop.";
      await onYield(view, { waits: true, refuses });
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of this computer").click();
      await inLine(at, "Keep").click();
      await at.getByText("Keeping…").waitFor();
      const open = (name) => dialog(page).getByRole("button", { name, exact: true }).click();
      await open("General");
      await open("Computers");
      await at.getByText("Keeping…").waitFor();
      await open("General");
      await letGo(view);
      await open("Computers");
      await at.getByRole("alert").getByText(refuses).waitFor();
      // A question that nobody works on ends with the page.
      await open("General");
      await open("Computers");
      await at.getByRole("button").nth(1).waitFor();
      assert.equal(await at.getByRole("group").count(), 0);
      assert.equal((await yields(view)).length, 1);
    }));

  test("of a computer that went away keep what was read, with the time, without colour or button", () =>
    atProjects({}, async (view, page, computers) => {
      const at = line(page, "expense-cli", "macbook-air");
      await inLine(at, "Keep the plan of this computer").click();
      await tellPaired(
        view,
        computers.map((one) => ({ ...one, state: "away" })),
      );
      await at.getByText("As of 14:31").waitFor();
      assert.equal(await flat(at), "Also on macbook-air Both computers have a plan. As of 14:31");
      assert.equal(await part(page).getByRole("button").count(), 0);
      const colours = await at
        .locator("span")
        .evaluateAll((all) => [...new Set(all.map((one) => getComputedStyle(one).color))]);
      assert.equal(colours.length, 1);
      assert.equal(
        await flat(line(page, "shop-web", "build-server")),
        "Nothing was read from build-server yet.",
      );
      // Back again, the question that nobody answered is gone.
      await tellPaired(view, computers);
      await at.getByRole("button").nth(1).waitFor();
      assert.equal(await at.getByRole("group").count(), 0);
    }));

  test("have their plans read while the page is open, and not before or after", async () => {
    const view = await harness.open({ address: "lite:ask", ...WITH_REPOSITORIES });
    try {
      const { page } = view;
      const shown = async () =>
        (await farLog(view)).filter(({ method }) => method === "plan.show").length;
      const [air] = await pairProjects(view);
      await page.waitForFunction(() => window.far.log.length >= 4);
      assert.equal(await shown(), 0);
      await openSettings(view, "computers");
      await part(page).getByRole("button").nth(3).waitFor();
      assert.equal(await shown(), 3);
      await dialog(page).getByRole("button", { name: "General", exact: true }).click();
      await view.send({ type: "farNews", computer: air.ref, seq: 2 });
      await page.waitForTimeout(1500);
      assert.equal(await shown(), 3);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });
});
