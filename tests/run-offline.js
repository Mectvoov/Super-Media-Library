#!/usr/bin/env node
"use strict";

const { readdirSync } = require("node:fs");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");

for (const suite of ["unit", "integration"]) {
  const dir = join(__dirname, suite);
  const files = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".test.js"))
    .map(entry => join(dir, entry.name))
    .sort();
  if (!files.length) {
    console.error(`No test files found in ${dir}`);
    process.exitCode = 1;
    break;
  }
  console.log(`\n== ${suite}: ${files.length} files ==`);
  const child = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
  if (child.error || child.status !== 0) {
    if (child.error || child.signal) console.error(child.error || `Test process stopped: ${child.signal}`);
    process.exitCode = child.status || 1;
    break;
  }
}
