import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Vitest's global setup: the shortlist folder the tests share (`JOB_SCOUT_DIR` of `vitest.config.ts`) is
 * removed when the run ends, not left in the temp folder.
 */
export default function setup(): () => void {
  return () => {
    rmSync(join(tmpdir(), "job-scout-tests"), { recursive: true, force: true });
  };
}
