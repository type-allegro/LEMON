// The task of the demo: what the agents are asked, the repository they work in, and the names the
// steps wait for. README.md beside this file describes the folder that holds one; prompts.json,
// template/ and standins/ here are the task of the rehearsal. checkTask() names everything a folder
// lacks before anything is started.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** The task of the rehearsal. Everybody who worked on LEMON may have read it. */
export const REHEARSAL = here;

/** Every field of prompts.json. `words` is any text, `path` a path inside the repository. */
const FIELDS = {
  "models.claude-code": "words",
  "models.codex": "words",
  "models.desktop": "words",
  task: "words",
  denyReason: "words",
  steer: "words",
  again: "words",
  typed: "words",
  "run.title": "words",
  "run.task": "words",
  "run.codex": "words",
  "run.claude-code": "words",
  cursor: "words",
  personLine: "words",
  "desktop.title": "words",
  "desktop.prompt": "words",
  "desktop.message": "words",
  "names.folder": "words",
  "names.firstCommit": "words",
  "names.entry": "path",
  "names.answer": "words",
  "names.beside": "path",
  "names.changed": "path",
  "names.newFile": "path",
  "names.word": "words",
  "names.commit": "words",
  "names.run.commit": "words",
  "names.run.codex.file": "path",
  "names.run.codex.text": "words",
  "names.run.claude-code.file": "path",
  "names.run.claude-code.text": "words",
  "names.cursor.heading": "words",
  "names.cursor.newFile": "path",
  "report.work": "korean",
  "report.question": "korean",
};

/** The scenarios of the stand-ins, each a list of actions. */
const SCENARIOS = [
  "claude",
  "claude-run",
  "claude-merge",
  "codex-run",
  "claude-desktop",
  "cursor-agent",
];

/** The scenarios that do the work of a step: a run that leaves the step out starts with their files. */
const WORK = { 4: ["claude"], 5: ["codex-run", "claude-run", "claude-merge"] };

const at = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);

/** The paths of all leaves of an object, as FIELDS names them. */
const leaves = (value, path = "") =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, inner]) => leaves(inner, path ? `${path}.${key}` : key))
    : [path];

const inside = (path) =>
  !isAbsolute(path) && normalize(path) === path && !path.startsWith("..") && !path.endsWith("/");

/** The files of a folder, as paths from it, in one order. */
const filesOf = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort();

/** The repository a folder lies in (its common .git, the same for every worktree), or null. */
function repositoryOf(folder) {
  try {
    return execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: folder,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function readJson(path, name, problems) {
  if (!existsSync(path)) {
    problems.push(`${name} is missing`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    problems.push(`${name} is not JSON: ${error.message}`);
    return null;
  }
}

/** The folders of standins/files that hold the work of the steps `left` out, in their order. */
const stagesOf = (scenarios, left) => [
  ...new Set(
    left
      .flatMap((step) => WORK[step] ?? [])
      .flatMap((name) => scenarios[name] ?? [])
      .flatMap((action) => action.from ?? []),
  ),
];

/**
 * Reads the task of `folder` and names everything that is missing or wrong in it, all at once:
 * `{task, problems}`. `real` asks for no stand-ins, unless the run leaves out steps whose work the
 * later ones need (`left`): that work comes from the files of the stand-ins.
 */
export function checkTask(folder, { real = false, left = [] } = {}) {
  const problems = [];
  const own = resolve(folder);
  if (!existsSync(own) || !statSync(own).isDirectory())
    return { task: null, problems: [`there is no folder ${own}`] };
  const rehearsal = realpathSync(own) === realpathSync(REHEARSAL);
  if (!rehearsal && repositoryOf(own) === repositoryOf(here) && repositoryOf(here))
    problems.push(
      "the folder is inside this repository: a task its implementers can read is not a new one",
    );
  const prompts = readJson(join(own, "prompts.json"), "prompts.json", problems);
  const template = join(own, "template");
  const files = join(own, "standins", "files");
  const has = (path) => existsSync(join(template, path));
  if (!existsSync(template)) problems.push("template/ is missing");

  if (prompts) {
    const wrong = new Set();
    for (const [field, kind] of Object.entries(FIELDS)) {
      const value = at(prompts, field);
      const say = (text) => {
        wrong.add(field);
        problems.push(`prompts.json: ${field} ${text}`);
      };
      if (value === undefined) say("is missing");
      else if (typeof value !== "string" || !value.trim()) say("must be a text that is not empty");
      else if (kind === "path" && !inside(value)) say(`must be a path inside template/: ${value}`);
      else if (kind === "korean" && !/[\uAC00-\uD7A3]/.test(value)) say("must be Korean");
    }
    for (const field of leaves(prompts))
      if (field !== "about" && !(field in FIELDS))
        problems.push(`prompts.json: ${field} is no field of the format`);

    /** Says `text` when the fields it is about are there and `ok` is false. */
    const need = (fields, ok, text) => {
      if (!fields.some((field) => wrong.has(field)) && !ok()) problems.push(text);
    };
    const { names } = prompts;
    need(
      ["names.folder"],
      () => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(names.folder),
      "names.folder must be the name of one folder, without spaces",
    );
    for (const field of ["names.commit", "names.run.commit"])
      need(
        [field],
        () => !/['\n]/.test(at(prompts, field)),
        `${field} is typed in a shell between single quotes: no quote and one line`,
      );
    need(
      ["cursor"],
      () => !/["$`\\\n!]/.test(prompts.cursor),
      'cursor is typed in a shell between double quotes: no ", $, `, \\, ! and one line',
    );
    need(
      ["report.question"],
      () => /지$/.test(names && prompts.report.question),
      "report.question must end in 지, as in 금액을 어떻게 쓸지: the report puts 몰라 after it",
    );
    // What the steps wait for has to be in the words the agents are given.
    for (const [text, name] of [
      ["steer", "names.newFile"],
      ["task", "names.word"],
      ["cursor", "names.cursor.heading"],
      ["cursor", "names.cursor.newFile"],
    ])
      need(
        [text, name],
        () => at(prompts, text).includes(at(prompts, name)),
        `${text} does not name ${name} (${at(prompts, name)})`,
      );
    need(
      ["task"],
      () => /\bnpm (i|install|add) \S/.test(prompts.task),
      "task asks for no npm install <package>: step 3 refuses one",
    );
    for (const field of ["task", "steer", "again", "run.task", "cursor"])
      need(
        [field],
        () => at(prompts, field).includes("npm test"),
        `${field} does not ask for npm test`,
      );
    need(
      ["task"],
      () => /ask_decision/.test(prompts.task) && /report_step/.test(prompts.task),
      "task does not name the tools report_step (its plan) and ask_decision (its question)",
    );

    if (existsSync(template)) {
      for (const field of ["names.entry", "names.beside"])
        need(
          [field],
          () => has(at(prompts, field)),
          `template/ has no ${at(prompts, field)} (${field})`,
        );
      for (const field of ["names.newFile", "names.cursor.newFile"])
        need(
          [field],
          () => !has(at(prompts, field)),
          `template/ has ${at(prompts, field)} already: ${field} is a file an agent makes`,
        );
      if (!has("README.md")) problems.push("template/ has no README.md: the person writes in it");
      else
        need(
          ["names.cursor.heading"],
          () => !readFileSync(join(template, "README.md"), "utf8").includes(names.cursor.heading),
          "template/README.md has the heading of names.cursor.heading already",
        );
      const manifest = readJson(join(template, "package.json"), "template/package.json", problems);
      if (manifest) {
        if (!manifest.scripts?.test)
          problems.push(
            "template/package.json has no script test: npm test is the check of the demo",
          );
        if (manifest.dependencies || manifest.devDependencies)
          problems.push(
            "template/package.json has dependencies: the demo installs none, and step 3 shows that none came",
          );
        need(
          ["names.entry"],
          () =>
            [manifest.main, ...Object.values([manifest.bin ?? {}].flat()[0])]
              .concat(typeof manifest.bin === "string" ? manifest.bin : [])
              .some((path) => typeof path === "string" && normalize(path) === names.entry),
          "template/package.json names names.entry neither in bin nor in main: the map starts there",
        );
      }
      for (const name of ["node_modules", "package-lock.json", ".git"])
        if (has(name)) problems.push(`template/ must not have ${name}`);
    }
  }

  let scenarios = null;
  if (!real || left.some((step) => step in WORK)) {
    scenarios = readJson(
      join(own, "standins", "scenarios.json"),
      "standins/scenarios.json",
      problems,
    );
    for (const name of scenarios ? SCENARIOS : []) {
      if (!Array.isArray(scenarios[name]) || !scenarios[name].length) {
        problems.push(`standins/scenarios.json: ${name} is missing`);
        continue;
      }
      for (const { write, from } of scenarios[name])
        if (from && !existsSync(join(files, from, write)))
          problems.push(`standins/files/${from}/${write} is missing (${name} writes it)`);
    }
  }
  const task = prompts && {
    folder: own,
    rehearsal,
    prompts,
    names: prompts.names,
    template,
    files,
    scenarios,
    stages: scenarios ? stagesOf(scenarios, left) : [],
  };
  return { task, problems };
}

/** One hash of the words of a task and of its repository: what the report and the auditor compare. */
export function taskHash(task) {
  const hash = createHash("sha256").update(readFileSync(join(task.folder, "prompts.json")));
  for (const file of filesOf(task.template))
    hash.update(`\0${file}\0`).update(readFileSync(join(task.template, file)));
  return hash.digest("hex");
}

/** Keeps the task beside the results of the run: an auditor reads there what the agents were asked. */
export function keepTask(task, folder) {
  cpSync(join(task.folder, "prompts.json"), join(folder, "prompts.json"));
  cpSync(task.template, join(folder, "template"), { recursive: true });
}

/** What result.json says about the task. */
export const taskRecord = (task) => ({
  name: task.names.folder,
  from: task.rehearsal ? "tests/ext/demo" : basename(task.folder),
  rehearsal: task.rehearsal,
  sha256: taskHash(task),
  report: task.prompts.report,
});
