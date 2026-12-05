// agbossjs/agboss#1233 AC1 — `.gitignore` ignores what an interrupted skills sync leaves in any
// example's `.agents/` (`.agboss-skills-lock/`, `.agboss-skills-lock-new-<rand>/`, and
// `.agboss-skills-<rand>[-old]/`), so `git status` stays clean and `git add -A` stages none of them,
// while `.agents/skills/agboss/` itself stays committable.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(join(tmpdir(), "examples-gitignore-"));

after(() => rmSync(scratch, { recursive: true, force: true }));

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

describe("#1233 AC1: interrupted skills-sync leftovers in any example leave git status clean", () => {
  it("AC1: lock, lock-new, staging and old-swap folders are ignored; .agents/skills/agboss stays tracked", () => {
    const repo = join(scratch, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q"]);
    git(repo, ["config", "user.email", "test@agboss.dev"]);
    git(repo, ["config", "user.name", "AGBoss Test"]);
    writeFileSync(join(repo, ".gitignore"), readFileSync(join(ROOT, ".gitignore"), "utf8"));
    git(repo, ["add", ".gitignore"]);
    git(repo, ["commit", "-q", "-m", "init"]);

    for (const project of ["01-hello-agboss", "06-enterprise-agent-mesh/1-order-gateway"]) {
      for (const leftover of [
        ".agboss-skills-lock/owner",
        ".agboss-skills-lock-new-6ba09350/owner",
        ".agboss-skills-6ba09350/SKILL.md",
        ".agboss-skills-6ba09350-old/SKILL.md",
      ]) {
        const file = join(repo, project, ".agents", leftover);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "interrupted\n");
      }
      mkdirSync(join(repo, project, ".claude", "skills"), { recursive: true });
      symlinkSync("../../.agents/skills/agboss", join(repo, project, ".claude", "skills", "agboss"));
    }

    assert.equal(git(repo, ["status", "--porcelain"]), "");
    git(repo, ["add", "-A"]);
    assert.equal(git(repo, ["status", "--porcelain"]), "");

    const realSkill = join(repo, "01-hello-agboss", ".agents", "skills", "agboss", "SKILL.md");
    mkdirSync(dirname(realSkill), { recursive: true });
    writeFileSync(realSkill, "# agboss\n");
    assert.match(git(repo, ["status", "--porcelain"]), /^\?\? 01-hello-agboss\//u);
  });
});
