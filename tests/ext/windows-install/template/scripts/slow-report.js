// A report that takes 90 seconds. While it runs, .slow-report holds its process ID.
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const at = (...parts) => join(__dirname, "..", ...parts);
writeFileSync(at(".slow-report"), String(process.pid));
let second = 0;
setInterval(() => {
  second += 1;
  console.log(`Reading month ${second} of 90`);
  if (second < 90) return;
  writeFileSync(at("report", "slow-report.txt"), "Every month was read.\n");
  process.exit(0);
}, 1000);
