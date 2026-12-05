import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { Clock, Logger, type LogEntry } from "@agboss/core";
import { ModelProviderMessageRole, PromptCaching, Reasoning, type ModelProviderRequest } from "@agboss/core/models";
import type { Milliseconds } from "@agboss/core/units";

const HERE = dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string): string => join(HERE, "fixtures", name);

export class RealClock extends Clock {
  override now(): Date {
    return new Date();
  }
  override sleep(delay: Milliseconds): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, delay));
  }
}

export class MemoryLogger extends Logger {
  readonly entries: LogEntry[] = [];
  override write(entry: LogEntry): void {
    this.entries.push(entry);
  }
}

export interface Call {
  readonly args: string[];
  readonly stdin: string;
  readonly schema?: string;
  readonly cwd: string;
  readonly env: string[];
  readonly files: string[];
  readonly startedAt?: number;
  readonly pid?: number;
  readonly grandchild?: number;
}

const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export interface FakeCli {
  readonly binary: string;
  readonly calls: () => Call[];
  /** pids the hanging `features list` of mode hang-features-child recorded: itself, then its child. */
  readonly listingPids: () => number[];
}

export interface FakeRun {
  readonly events?: readonly Record<string, unknown>[];
  readonly stderr?: string;
  readonly exitCode?: number;
}

function buildFakeCli(dir: string, files: readonly string[], mode: string, orderLog?: string): FakeCli {
  const log = join(dir, "calls.jsonl");
  const binary = join(dir, "cli");
  writeFileSync(
    binary,
    `#!/bin/sh\nORDER_LOG="${orderLog ?? ""}" exec "${process.execPath}" "${join(HERE, "fake-cli.js")}" "${files.join(",")}" ${mode} "${log}" "$@"\n`,
  );
  chmodSync(binary, 0o755);
  return {
    binary,
    listingPids: () =>
      existsSync(`${log}.features`) ? readFileSync(`${log}.features`, "utf8").split("\n").filter(Boolean).map(Number) : [],
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((row) => JSON.parse(row) as Call)
        : [],
  };
}

/** An executable that stands in for a vendor CLI: replays `replay` (fixtures, in order) in `mode`. */
export function fakeCli(replay: readonly string[], mode = "replay", orderLog?: string): FakeCli {
  const dir = mkdtempSync(join(tmpdir(), "fake-cli-"));
  made.push(dir);
  return buildFakeCli(dir, replay.map(fixture), mode, orderLog);
}

/** An executable that stands in for a vendor CLI: replays scripted stdout JSONL, stderr and exit code per run. */
export function fakeCliRuns(runs: readonly FakeRun[]): FakeCli {
  const dir = mkdtempSync(join(tmpdir(), "fake-cli-"));
  made.push(dir);
  const files = runs.map((run, index) => {
    const base = join(dir, `run-${String(index)}.jsonl`);
    const lines = (run.events ?? []).map((event) => JSON.stringify(event)).join("\n");
    writeFileSync(base, lines === "" ? "" : `${lines}\n`);
    if (run.stderr !== undefined) writeFileSync(`${base}.stderr`, run.stderr);
    if (run.exitCode !== undefined) writeFileSync(`${base}.exit`, String(run.exitCode));
    return base;
  });
  return buildFakeCli(dir, files, "replay");
}

export const QUOTE_TOOL = {
  name: "calculate-quote",
  description: "Computes a quote",
  parameters: {
    type: "object",
    properties: { seats: { type: "number" }, tier: { type: "string", enum: ["basic", "pro"] } },
    required: ["seats", "tier"],
  },
};

export function request(over: Partial<ModelProviderRequest> = {}): ModelProviderRequest {
  return {
    model: "openai/gpt-4o-mini",
    messages: [
      { role: ModelProviderMessageRole.System, text: "You are a quote advisor <b>" },
      { role: ModelProviderMessageRole.User, text: "A quote for 12 seats & the pro tier?" },
    ],
    tools: [QUOTE_TOOL],
    temperature: 0,
    maxTokens: undefined,
    reasoning: Reasoning.modelDecides(),
    promptCaching: PromptCaching.off(),
    signal: new AbortController().signal,
    ...over,
  };
}
