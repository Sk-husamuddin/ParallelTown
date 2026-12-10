#!/usr/bin/env node
/**
 * color-lint.mjs — Scan frontend/src/ (except scene/) for reserved signal colours
 * and the gold accent (#F5A623). Exit non-zero if any are found.
 *
 * Reserved signal colours (3D assets only):
 *   #00E5FF #FF6200 #FF9100 #FF1744 #FFB300 #00E676
 * Website UI chrome colour (never decorative):
 *   #F5A623 gold
 */

import fs from "fs";
import path from "path";

const RESERVED = [
  "#00E5FF",
  "#FF6200",
  "#FF9100",
  "#FF1744",
  "#FFB300",
  "#00E676",
  "#F5A623",
];

const SRC_DIR = path.join(process.cwd(), "src");

let fails = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "scene") continue; // skip scene dir
      walk(full);
    } else if (
      entry.isFile() &&
      [".ts", ".tsx", ".js", ".jsx"].some((ext) => entry.name.endsWith(ext))
    ) {
      const content = fs.readFileSync(full, "utf-8");
      for (const hex of RESERVED) {
        const regex = new RegExp(hex.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        if (regex.test(content)) {
          console.error(`  ${full}: contains reserved colour ${hex}`);
          fails++;
        }
      }
    }
  }
}

walk(SRC_DIR);

if (fails > 0) {
  console.error(`\n${fails} reserved colour violation(s) found.`);
  process.exit(1);
} else {
  console.log("No reserved colour violations found.");
  process.exit(0);
}
