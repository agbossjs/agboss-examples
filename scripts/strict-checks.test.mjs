// agbossjs/agboss#763 AC2 & #1002 — every example's `npm run check` runs `agboss check` on every
// application it has plus `agboss gate check pull-request --cassettes`, with `gates.yaml` turning
// language warnings into errors and keeping Day-0 hardware signing dormant until initialized.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { PROJECTS } from "./run-all.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIPPED = new Set(["node_modules", ".agboss", ".packed", ".artifacts", "dist", "cases"]);

/** The project's application files, relative to it (negative fixtures under `cases/` left out). */
function applicationsOf(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : applicationsOf(join(dir, entry.name), base);
    return entry.name.endsWith(".application.ts") ? [relative(base, join(dir, entry.name)).split(sep).join("/")] : [];
  });
}

/** Every command segment of a script, split on `&&`. */
const segmentsOf = (script) =>
  script
    .split("&&")
    .map((part) => part.trim())
    .filter(Boolean);

/** Every `agboss check …` of a script. */
const agbossChecksOf = (script) =>
  segmentsOf(script).filter((part) => /^agboss check(\s|$)/.test(part));

/** Every `agboss gate check …` of a script. */
const agbossGateChecksOf = (script) =>
  segmentsOf(script).filter((part) => /^agboss gate check(\s|$)/.test(part));

describe("#763 / #1002: every example checks every application strictly via gates.yaml and gate check", () => {
  for (const project of PROJECTS) {
    it(`${project.name}: npm run check runs agboss check on each application plus agboss gate check pull-request --cassettes`, () => {
      const dir = join(ROOT, project.name);
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      assert.equal(
        pkg.scripts.postinstall,
        "agboss check --sync-only",
        `${project.name}: postinstall must sync skills via agboss check --sync-only`,
      );

      const gatesPath = join(dir, "gates.yaml");
      assert.ok(existsSync(gatesPath), `${project.name}: missing Day-0 gates.yaml`);
      const gates = readFileSync(gatesPath, "utf8");
      assert.match(gates, /warnings:\s*error/, `${project.name}: gates.yaml must set language.warnings: error`);
      assert.match(gates, /mode:\s*hardware/, `${project.name}: gates.yaml must declare Day-0 signing.mode: hardware`);
      assert.equal(
        existsSync(join(dir, "signers.jsonl")),
        false,
        `${project.name}: Day-0 signing must stay uninitialized (no committed signers.jsonl)`,
      );

      const checks = agbossChecksOf(pkg.scripts.check);
      assert.ok(checks.length > 0, `${project.name}: its check script runs no agboss check`);
      const gateChecks = agbossGateChecksOf(pkg.scripts.check);
      assert.ok(gateChecks.length > 0, `${project.name}: its check script runs no agboss gate check`);
      for (const command of gateChecks) {
        assert.match(command, /\bpull-request(\s|$)/, `${project.name}: "${command}" without pull-request`);
        assert.match(command, /\s--cassettes(\s|$)/, `${project.name}: "${command}" without --cassettes`);
      }

      const checked = new Set(
        checks.map((command) => /--application\s+(\S+)/.exec(command)?.[1] ?? pkg.agboss.application),
      );
      assert.deepEqual(
        [...checked].sort(),
        applicationsOf(dir).sort(),
        `${project.name}: the applications its check covers`,
      );
    });
  }
});
