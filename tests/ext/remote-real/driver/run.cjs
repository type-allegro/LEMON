"use strict";
// What the driver does in the VS Code window of its computer: the laptop's scenario, or the desktop's
// answers to it. The plan is in LEMON_REMOTE_REAL_PLAN; the result goes to the plan's result file.
const fs = require("node:fs");
const { Driver } = require("./base.cjs");

exports.run = async function run() {
  const plan = JSON.parse(fs.readFileSync(process.env.LEMON_REMOTE_REAL_PLAN, "utf8"));
  const d = new Driver(plan);
  const role = require(plan.role === "desktop" ? "./desktop.cjs" : "./laptop.cjs");
  let error = null;
  try {
    await d.start();
    await role.run(d);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    d.log(`FAILED: ${caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)}`);
    if (role.failed) await role.failed(d).catch((e) => d.log(`after the failure: ${String(e)}`));
  }
  fs.writeFileSync(plan.result, JSON.stringify({ ...d.result(), error }, null, 2));
};
