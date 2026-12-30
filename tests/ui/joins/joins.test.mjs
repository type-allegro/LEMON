// The switch of each project in the settings: whether its new conversations connect by themselves
// (docs/desktop.md section 5.2, docs/inside.md section 4).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openSettings, SETTINGS } from "../setup/table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the page of the agents, and expects no error and no request to the outside. */
const atAgents = async (options, run) => {
  const view = await harness.open({ address: "lite:ask", ...SETTINGS, ...options });
  try {
    await openSettings(view, "agents");
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const section = (page) =>
  page.getByRole("region", { name: /^(Connect new conversations|새 대화 자동 연결)$/ });
const switches = (page) => section(page).getByRole("switch");
const of = (page, project) =>
  page.getByRole("switch", { name: `Connect new conversations of ${project}`, exact: true });
const projectsOf = (page) => page.evaluate(() => window.harness.sample.state.projects);

test("every project of the menu has its switch, which counts at once", () =>
  atAgents({}, async (view, page) => {
    const projects = await projectsOf(page);
    assert.ok(projects.length > 1);
    assert.equal(await switches(page).count(), projects.length);
    const [first, second] = projects;
    await view.answer("app.joins", { result: {} });
    await of(page, second.name).click();
    assert.equal(await of(page, second.name).isChecked(), false);
    assert.equal(await of(page, first.name).isChecked(), true);
    const [sent] = await view.calls("app.joins");
    assert.match(sent.change, /\S{8,}/);
    assert.deepEqual({ ...sent, change: "" }, { project: second.id, joins: false, change: "" });

    await of(page, second.name).press("Space");
    assert.equal(await of(page, second.name).isChecked(), true);
    const joins = (await view.calls("app.joins")).map((one) => one.joins);
    assert.deepEqual(joins, [false, true]);
  }));

test("a refusal puts the switch back with the reason", () =>
  atAgents({}, async (view, page) => {
    const [{ name }] = await projectsOf(page);
    await view.answer("app.joins", { error: { message: "The host is busy." } });
    await of(page, name).click();
    await section(page).getByRole("alert").filter({ hasText: "The host is busy." }).waitFor();
    assert.equal(await of(page, name).isChecked(), true);
    await view.answer("app.joins", { result: {} });
    await of(page, name).click();
    assert.equal(await section(page).getByRole("alert").innerText(), "");
    assert.equal(await of(page, name).isChecked(), false);
  }));

test("the switches show what the host says, and nothing stands there without a project", () =>
  atAgents({}, async (view, page) => {
    const projects = await projectsOf(page);
    const [one, other] = projects;
    const same = { ...other, name: one.name, above: "client", joins: false };
    await view.put({ projects: [{ ...one, above: "tools" }, same] });
    await of(page, `${one.name} (client)`).waitFor();
    assert.equal(await of(page, `${one.name} (client)`).isChecked(), false);
    assert.equal(await of(page, `${one.name} (tools)`).isChecked(), true);
    await view.put({ projects: [] });
    await section(page).waitFor({ state: "detached" });
  }));

test("without the host nothing can be switched", () =>
  atAgents({}, async (view, page) => {
    await view.send({ type: "host", host: { state: "away" } });
    await page.waitForFunction(() => document.querySelector("[role=switch]").disabled);
    for (const one of await switches(page).all()) assert.ok(await one.isDisabled());
  }));

for (const mode of ["lite", "pro"])
  for (const width of [1440, 480])
    test(`${mode} ${width}: the switches can be read and reached`, async () => {
      for (const language of ["en", "ko"])
        for (const theme of ["light", "dark"])
          await atAgents(
            { address: `${mode}:ask`, size: { width, height: 700 }, language, theme },
            async (_view, page) => {
              await switches(page).last().scrollIntoViewIfNeeded();
              const within = "[role=dialog]";
              assert.deepEqual(await measure(page, { within }), [], `${language} ${theme}`);
              assert.deepEqual(await measureControls(page, { within }), [], `${language} ${theme}`);
            },
          );
    });
