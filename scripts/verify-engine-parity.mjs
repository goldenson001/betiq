import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compareEngines } from "./parity-report.mjs";

const baseline = "465962778ec649553bbe1700ad8c96076cb104ab";
const root = process.cwd();
const fixtures = resolve(process.argv[2] || "scripts/parity-fixtures.json");
const work = mkdtempSync(join(tmpdir(), "betiq-parity-"));
// Pure engine calls only. A DB access is a test failure, not a real connection.
const noDb = 'export const db = new Proxy({}, { get(_, key) { throw new Error("Parity test forbids DB access: " + String(key)); } });\n';
function run(ref, name, mode = "default") {
  const dir = join(work, name);
  mkdirSync(dir);
  const archive = join(work, name + ".tar");
  execFileSync("git", ["archive", "--format=tar", "--output=" + archive, ref], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", dir]);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(join(root, "scripts/parity-worker.ts"), join(dir, "scripts/parity-worker.ts"));
  writeFileSync(join(dir, "src/lib/db.ts"), noDb);
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  const env = { PATH: process.env.PATH, HOME: work, NODE_ENV: "test", DISABLE_SCHEDULER: "true",
    DATABASE_URL: "file:./parity-do-not-use.db" };
  const output = execFileSync("bun", ["run", "scripts/parity-worker.ts", fixtures, mode], {cwd: dir, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024});
  return JSON.parse(output.trim());
}
try {
  const original = run(baseline, "legacy");
  const view = run("HEAD", "legacy-view", "legacy-view");
  assert.deepEqual(view, original, "Legacy view diverged from pinned original engine");
  console.log("Legacy view exactly reproduces pinned original for all controlled fixtures");
  const report = compareEngines(original, run("HEAD", "rebuild"));
  console.log("Pinned baseline: " + baseline);
  console.log("Fixture file: " + fixtures);
  console.log(JSON.stringify(report, null, 2));
  // These are comparison measurements, not live accuracy or parity assertions.
  if (!report.totals.shared) throw new Error("No comparable markets");
  if (process.env.GITHUB_STEP_SUMMARY) {
    const t = report.totals;
    const previous = readFileSync(process.env.GITHUB_STEP_SUMMARY, "utf8");
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, previous + "\n## Engine comparison (controlled inputs)\n\n" +
      "Fixtures: " + t.fixtures + " · Shared markets: " + t.shared + " · Identical selections: " + t.sameSelection +
      " · Identical selection and probability: " + t.sameProbability + " · Legacy-only: " + t.oldOnly +
      " · Rebuild-only: " + t.newOnly + "\n\nNot a live website or historical accuracy comparison.\n");
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
