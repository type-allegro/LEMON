// A picture is evidence only when it shows what its name says (docs/desktop.md section 17): the whole
// windows of Lite, the requests, the setup and the notices are opened as tests/ui/shots.mjs opens
// them, and what makes each of these states is on the screen.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness, sizeOf } from "../harness.ts";
import { drafts } from "../sample.ts";
import { chosen, TABLE } from "../table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Every whole window of this half: neither a piece of one nor a part of the page of the parts. */
const OWN =
  /^(lite|setup)-|^pro-(ended|cleared|trust|lost|stopped|versions|closing|settings|records|refused|not-started)/;
const WINDOWS = TABLE.filter(
  ({ name, piece, of, part }) => OWN.test(name) && !piece && !of && !part,
);
const seen = new Set();

/** Opens the window of a picture and expects no error and no request to the outside. */
const shows = (name, run, language = "en") => {
  const [shot, ...others] = chosen([name]);
  assert.equal(others.length, 0, `${name} is one line`);
  assert.ok(WINDOWS.includes(shot), `${name} is a whole window`);
  seen.add(name);
  return test(`${name} in ${language}`, async () => {
    const { draft, size = sizeOf(draft), open, before } = shot;
    const view = await harness.open({ address: draft, size, language, theme: "dark", ...open });
    try {
      await before?.(view);
      await run(view.page, view);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });
};

const block = (page, id) => page.locator(`[data-block="${id}"]`);
const says = async (page, id, text) => assert.match(await block(page, id).innerText(), text);
const waiting = (page) =>
  page
    .locator(".lite-waiting")
    .evaluateAll((all) => all.map(({ dataset }) => dataset.block).sort());
const steps = (page, look) =>
  page
    .locator(`.lite-world .lite-${look}[data-block]`)
    .evaluateAll((all) => all.map(({ dataset }) => dataset.block).sort());
const percent = async (page, value) =>
  assert.match(
    await page.locator(".lite-head, .lite-narrow").first().innerText(),
    new RegExp(`\\b${value}\\s*%`),
  );
const cards = (page) => page.locator(".lite-panel, .lite-asks");
const notice = (page) => page.locator(".app-main > .ui-notice");
const told = async (page, text) => {
  await notice(page).filter({ hasText: text }).waitFor();
  assert.equal(await notice(page).count(), 1);
};
/** Who finished the two steps that were done beside each other. */
const finishedBy = (page) =>
  Promise.all(
    ["b1", "b2"].map((id) =>
      block(page, id)
        .locator(".lite-mark [role=img]")
        .evaluateAll((all) => all.map((mark) => mark.getAttribute("aria-label")).join()),
    ),
  );
const BOTH = ["Codex", "Claude Code"];
/** The steps in progress, those that wait and those that are done are the ones of this moment. */
const isAt = async (page, minute) => {
  const all = Object.entries(drafts.M[minute].st);
  const those = (is) => all.flatMap(([id, work]) => (is(work) ? [id] : [])).sort();
  assert.deepEqual(
    await waiting(page),
    those((work) => Boolean(work.wait)),
  );
  assert.deepEqual(
    await steps(page, "doing"),
    those((work) => work !== 1 && !work.wait),
  );
  assert.deepEqual(
    await steps(page, "done"),
    those((work) => work === 1),
  );
};

test("no other line of the table writes over one of these pictures", () => {
  for (const { name } of WINDOWS)
    assert.equal(TABLE.filter((shot) => shot.name === name).length, 1, name);
});

describe("the plan", { concurrency: 4 }, () => {
  shows("lite-start", (page) => page.getByText("/lemon app").first().waitFor());
  shows("lite-run", async (page) => {
    await percent(page, 47);
    await isAt(page, 867);
    await page.locator(".lite-goal").getByText("0.4 ready").waitFor();
  });
  shows("lite-run", (page) => page.locator(".lite-goal").getByText("0.4 완료").waitFor(), "ko");
  shows("lite-open", (page) => page.locator('[data-block="a2"].lite-opened .lite-tasks').waitFor());
  shows("lite-far", async (page) => {
    await percent(page, 45);
    assert.ok((await page.locator(".lite-feature").count()) > 8);
  });
  shows("lite-free", async (page) => {
    await page.getByRole("button", { name: "Project: expense-cli" }).waitFor();
    assert.equal(await page.locator(".lite-world ol [data-block]").count(), 3);
  });
  shows("lite-grow", async (page) => {
    await percent(page, 75);
    await page.getByText(/^Was 79%/).waitFor();
  });
  for (const name of ["lite-done", "lite-at-904"])
    shows(name, async (page) => {
      await percent(page, 100);
      await page.locator(".lite-goal.lite-done").waitFor();
      assert.deepEqual(await steps(page, "doing"), []);
    });
  for (const minute of [830, 850, 867, 878])
    shows(`lite-at-${minute}`, (page) => isAt(page, minute));
  shows("lite-at-871", async (page) => {
    await isAt(page, 871);
    assert.deepEqual(await waiting(page), ["ax", "b3"]);
    assert.deepEqual(await finishedBy(page), BOTH);
    assert.equal(await cards(page).count(), 1);
  });
  shows("lite-at-873", async (page) => {
    await isAt(page, 873);
    assert.deepEqual(await waiting(page), ["b4"]);
    await says(page, "b4", /Asks to apply to main/);
  });
  shows("lite-projects", async (page) => {
    const rows = await page.getByRole("menu").getByRole("menuitemcheckbox").allInnerTexts();
    const texts = rows.map((text) => text.split(/\s+/).filter(Boolean));
    assert.deepEqual(
      texts.map(([name]) => name),
      ["expense-cli", "shop-web", "notes-api", "expense-cli"],
    );
    assert.deepEqual(
      texts.map((words) => Number(words.find((word) => /^\d$/.test(word)) ?? 0)),
      [2, 1, 0, 0],
    );
    assert.ok(texts[3].includes("work/2025"));
    assert.deepEqual(await finishedBy(page), BOTH);
  });
  shows("lite-long", async (page) => {
    await page.getByRole("button", { name: /expense-cli-for-the-whole-family/ }).waitFor();
    await says(page, "a2", /Recurring expenses that come back/);
  });
  for (const name of ["lite-names", "lite-names-small"])
    shows(name, async (page) => {
      await page
        .getByRole("button", { name: /^Project: expense-cli-for-the-whole-.*2026$/ })
        .waitFor();
      await cards(page)
        .getByText(/^Install date-fns so that the last day/)
        .waitFor();
    });
  shows("lite-names-plan", (page) =>
    cards(page)
      .getByText(/^Amounts are whole cents in every file/)
      .waitFor(),
  );
});

describe("the requests", { concurrency: 4 }, () => {
  shows("lite-plan", async (page) => {
    await percent(page, 0);
    await cards(page).getByText("Start with this plan?").waitFor();
  });
  for (const name of ["lite-ask", "lite-small"])
    shows(name, async (page) => {
      await percent(page, 54);
      await cards(page).getByText("Install date-fns?").waitFor();
      await cards(page).getByText("What day is 03/04/2026?").waitFor();
    });
  shows("lite-pick", async (page) => {
    assert.equal(await cards(page).getByRole("button", { name: "Choose" }).count(), 2);
    assert.deepEqual(await waiting(page), ["ax", "b3"]);
  });
  shows("lite-apply", async (page) => {
    await percent(page, 62);
    await says(page, "b4", /Asks to apply to main/);
  });
  shows("lite-deny", (page) => cards(page).getByRole("textbox").waitFor());
  shows("lite-always", (page) => page.getByRole("menu").getByText("npm install …").waitFor());
  shows("lite-question", async (page) => {
    assert.deepEqual(await waiting(page), ["a3"]);
    await says(page, "a3", /Asks three questions/);
    await cards(page).getByText("1 of 3").waitFor();
  });
  shows("lite-several", async (page) => {
    assert.deepEqual(await waiting(page), ["a3"]);
    await cards(page).getByText("3 of 3").waitFor();
  });
  shows("lite-text", async (page) => {
    assert.equal(await cards(page).locator("ol > li").count(), 7);
    assert.equal(await cards(page).locator("ul > li").count(), 2);
  });
  shows("lite-cursor", async (page) => {
    assert.deepEqual(await waiting(page), ["d1"]);
    assert.doesNotMatch(await block(page, "d1").innerText(), /question/);
    await cards(page).getByRole("button", { name: "Go on in Cursor" }).waitFor();
  });
  shows("lite-terminal", async (page) => {
    assert.deepEqual(await waiting(page), ["c3"]);
    await says(page, "c3", /Asking in Codex\s*Waiting\s*1 min/);
    await cards(page).getByText("Allowed in Claude Code").waitFor();
    assert.deepEqual(await finishedBy(page), BOTH);
  });
  shows("lite-terminal", (page) => says(page, "c3", /Codex에서 묻는 중/), "ko");
});

describe("the notices", { concurrency: 4 }, () => {
  for (const [name, text] of [
    ["lite-ended", /Claude Code’s conversation has ended/],
    ["lite-cleared", /A new conversation began in Claude Code/],
  ])
    shows(name, async (page) => {
      await told(page, text);
      await page.locator(".ui-title").waitFor();
      await says(page, "a2", /Stopped/);
      assert.deepEqual(await waiting(page), []);
    });
  shows("lite-ended-narrow", async (page) => {
    await told(page, /conversation has ended/);
    await percent(page, 54);
    await cards(page).getByText("Install date-fns?").waitFor();
  });
  shows("lite-proposed", async (page) => {
    await told(page, /The plan has not started yet/);
    await notice(page).getByRole("button", { name: "Start" }).waitFor();
    assert.deepEqual(await waiting(page), []);
  });
  for (const name of ["pro-ended", "pro-ended-narrow"])
    shows(name, (page) => told(page, /conversation has ended/));
  shows("pro-cleared", (page) => told(page, /A new conversation began/));
  for (const mode of ["lite", "pro"]) {
    shows(`${mode}-trust`, (page) => told(page, /Codex does not run LEMON’s hook yet/));
    shows(`${mode}-lost`, (page) => told(page, /Reconnecting…/));
    shows(`${mode}-stopped`, (page) => told(page, /stopped[\s\S]*at 14:3\d\./));
    shows(`${mode}-records-full`, (page) => told(page, /The disk is full/));
    shows(`${mode}-records-readonly`, (page) => told(page, /may not write in its data folder/));
    shows(`${mode}-records-kept`, (page) => told(page, /journal\.sqlite\.damaged-\d+/));
    shows(`${mode}-refused`, async (page) => {
      await told(page, /still running in this project/);
      await notice(page).getByRole("button", { name: "Hide" }).waitFor();
    });
    shows(`${mode}-not-started`, async (page) => {
      await told(page, /did not start\.[\s\S]*cannot write in its data folder: \/home/);
      await page.getByRole("button", { name: "Start again" }).waitFor();
    });
    const older = ["An older LEMON is still at work", ["0.1.0", "0.0.9"]];
    for (const [name, title, versions, why] of [
      [`${mode}-versions`, "Install the newer LEMON", ["0.1.0", "0.2.0"], /newer/],
      [`${mode}-versions-older`, ...older, /still runs/],
      [`setup-versions-${mode}`, ...older, /still runs/],
      [
        `${mode}-versions-stays`,
        "An older LEMON did not end",
        ["0.1.0", "0.0.9"],
        /was asked to end and still runs/,
      ],
      [`${mode}-versions-records`, "Install the newer LEMON", ["0.1.0"], /records in \/home/],
    ])
      shows(name, async (page) => {
        await page.getByRole("heading", { name: title }).waitFor();
        await page.getByText("0.1.0").waitFor();
        assert.deepEqual(await page.locator(".versions-card dd").allInnerTexts(), versions);
        assert.match(await page.locator(".versions-card > p").innerText(), why);
        assert.equal(await notice(page).count(), 0);
      });
    for (const name of [`${mode}-versions-end`, `${mode}-versions-end-narrow`])
      shows(name, async (page) => {
        const question = page.getByRole("dialog", { name: "End the older LEMON?" });
        await question.getByText("LEMON 0.0.9, process 41208").waitFor();
        await question.getByRole("button", { name: "End it" }).waitFor();
      });
    shows(`${mode}-closing`, (page) =>
      page.getByRole("dialog").getByRole("button", { name: "Stop it and close" }).waitFor(),
    );
  }
  for (const [name, text] of [
    ["lite-records-kept-narrow", /journal\.sqlite\.damaged-\d+/],
    ["lite-not-started-narrow", /did not start\.\s*LEMON cannot write/],
  ])
    shows(name, (page) => told(page, text));
});

describe("the settings", { concurrency: 4 }, () => {
  const PAGES = {
    general: "Codex waits here for",
    agents: "LEMON’s hook is not trusted yet",
    rules: "npm install …",
    data: "269 MB",
    about: "by TYPE-ALLEGRO",
    "general-narrow": "Codex waits here for",
  };
  for (const mode of ["lite", "pro"])
    for (const [name, text] of Object.entries(PAGES))
      shows(`${mode}-settings-${name}`, (page) =>
        page.getByRole("dialog", { name: "Settings" }).getByText(text).first().waitFor(),
      );
});

describe("the setup", { concurrency: 4 }, () => {
  const MODE = "How much do you want to see?";
  const AGENTS = "Which agents should LEMON connect?";
  for (const mode of ["lite", "pro"]) {
    for (const [name, title, more] of [
      [`setup-mode-${mode}`, MODE],
      [`setup-mode-${mode}-1000`, MODE],
      [`setup-mode-${mode}-700`, MODE],
      [`setup-agents-${mode}`, AGENTS],
      [`setup-agents-${mode}-mixed`, AGENTS, "How to install"],
      [`setup-agents-${mode}-1000`, AGENTS, "How to install"],
      [`setup-agents-${mode}-700`, AGENTS, "How to install"],
      [`setup-agents-${mode}-failed`, AGENTS, "LEMON could not write 2 files."],
    ])
      shows(name, async (page) => {
        await page.getByRole("heading", { name: title }).waitFor();
        if (more) await page.getByText(more).waitFor();
        // Below 1060 the way stands over the question, and the page is never wider than its window.
        const { way, box, over } = await page.evaluate(() => ({
          way: document.querySelector(".setup-way").getBoundingClientRect().bottom,
          box: document.querySelector(".setup-box").getBoundingClientRect().top,
          over: document.documentElement.scrollWidth - innerWidth,
        }));
        assert.equal(way <= box, /-(1000|700)$/.test(name));
        assert.equal(over, 0);
      });
  }
  shows("setup-agents-lite-files", (page) => page.locator(".setup-files code").first().waitFor());
});

describe("the repairs of a settings file", { concurrency: 4 }, () => {
  const dialog = (page) => page.getByRole("dialog", { name: "Settings" });
  for (const [name, look] of [
    [
      "failed",
      (page) =>
        dialog(page)
          .getByRole("button", { name: /^Make it writable: / })
          .waitFor(),
    ],
    ["file", (page) => dialog(page).getByRole("button", { name: "Edit" }).waitFor()],
    ["editing", (page) => dialog(page).getByRole("button", { name: /^Save/ }).waitFor()],
    ["saved", (page) => dialog(page).getByText("Saved. Codex is connected.").waitFor()],
    ["stale", (page) => dialog(page).getByRole("button", { name: "Reload" }).waitFor()],
    ["asked", (page) => page.getByRole("button", { name: "Keep editing" }).waitFor()],
  ])
    for (const width of ["", "-narrow"])
      shows(`lite-repair-${name}${width}`, async (page) => {
        await dialog(page).waitFor();
        await look(page);
      });
});

test("no whole window is left without a look at what it shows", () => {
  assert.deepEqual(
    WINDOWS.map(({ name }) => name).filter((name) => !seen.has(name)),
    [],
  );
});
