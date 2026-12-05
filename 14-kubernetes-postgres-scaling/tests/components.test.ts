/**
 * The small components of the worker on their own: the two failure/summary actions and the three
 * HTTP clients of the other system, against the ledger stub (positive path and its failures).
 */
import { configureEnv } from "@agboss/core";
import { testService, testUnit } from "@agboss/core/testing";
import { describe, expect, it } from "vitest";
import { MarkJobFailedAction } from "../src/actions/mark-job-failed.action.js";
import { SummarizeBatchAction } from "../src/actions/summarize-batch.action.js";
import { scalingEnv } from "../src/scaling.env.js";
import { LedgerLookupClient } from "../src/services/ledger-lookup.client.js";
import { LedgerClient } from "../src/services/ledger.client.js";
import { JobRejectedError, WorkClient } from "../src/services/work.client.js";
import { ledgerStubForFile } from "./support/stub.js";

const stub = ledgerStubForFile();
const options = () => ({
  allowNetwork: ["127.0.0.1"],
  env: configureEnv(scalingEnv, { ledgerUrl: stub.current().url, podName: "pod-under-test", httpPort: 0, metricsPort: 0 }),
});
const signal = () => new AbortController().signal;
const request = (jobId: string) => ({
  jobId,
  durationMs: 0,
  executionId: "e",
  rootExecutionId: "r",
  instanceId: "i",
  pod: "p",
});

describe("MarkJobFailedAction and SummarizeBatchAction", () => {
  it("the failure path names the job that failed", async () => {
    const run = await testUnit(MarkJobFailedAction)({ job: { jobId: "j-failed", durationMs: 5 } });
    expect(run.output).toEqual({ jobId: "j-failed" });
  });

  it("the summary counts receipts as done, the rest as failed, and the distinct workers", async () => {
    const receipt = (jobId: string, instanceId: string) => ({ jobId, instanceId, pod: "p", entryId: `e-${jobId}` });
    const run = await testUnit(SummarizeBatchAction)({
      results: [receipt("a", "i1"), receipt("b", "i1"), receipt("c", "i2"), { jobId: "d" }],
    });
    expect(run.output).toEqual({ jobs: 4, succeeded: 3, failed: 1, workers: 2 });
  });

  it("an empty batch summarizes to zero", async () => {
    const run = await testUnit(SummarizeBatchAction)({ results: [] });
    expect(run.output).toEqual({ jobs: 0, succeeded: 0, failed: 0, workers: 0 });
  });
});

describe("the other system's clients", () => {
  it("LedgerClient records once per Idempotency-Key and its lookup finds the entry", async () => {
    const ledger = testService(LedgerClient, options());
    const entry = { jobId: "c-1", deliveredBy: "i", pod: "p" };

    const first = await ledger.run((client) => client.record(entry, { idempotencyKey: "k-c1", signal: signal() }));
    const again = await ledger.run((client) => client.record(entry, { idempotencyKey: "k-c1", signal: signal() }));
    const found = await ledger.run((client) => client.find("c-1", signal()));
    const missing = await ledger.run((client) => client.find("c-none", signal()));

    expect(again.output).toEqual(first.output);
    expect(found.output).toEqual(first.output);
    expect(missing.output).toBeUndefined();
    expect(stub.current().state().entries.filter((one) => one.jobId === "c-1")).toHaveLength(1);
  });

  it("LedgerClient refuses an entry the ledger refuses (HTTP 400)", async () => {
    const ledger = testService(LedgerClient, options());
    await expect(
      ledger.run((client) =>
        client.record({ jobId: undefined as unknown as string, deliveredBy: "i", pod: "p" }, { idempotencyKey: "k-bad", signal: signal() }),
      ),
    ).rejects.toThrow("the ledger refused the entry: HTTP 400");
  });

  it("LedgerLookupClient finds an entry the ledger holds and answers undefined for none", async () => {
    const recorder = testService(LedgerClient, options());
    await recorder.run((client) => client.record({ jobId: "l-1", deliveredBy: "i", pod: "p" }, { idempotencyKey: "k-l1", signal: signal() }));
    const lookup = testService(LedgerLookupClient, options());

    const found = await lookup.run((client) => client.find("l-1", signal()));
    const missing = await lookup.run((client) => client.find("l-none", signal()));

    expect(found.output).toMatchObject({ jobId: "l-1" });
    expect(missing.output).toBeUndefined();
  });

  it("WorkClient works a job once (200) and a rejected job fails with JobRejectedError (422)", async () => {
    const work = testService(WorkClient, options());
    await work.run((client) => client.work(request("w-ok")));
    expect(stub.current().state().work.filter((call) => call.jobId === "w-ok")).toHaveLength(1);

    const control = await fetch(`${stub.current().url}/control/rejects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: "w-bad" }),
    });
    expect(control.status).toBe(200);
    await expect(work.run((client) => client.work(request("w-bad")))).rejects.toBeInstanceOf(JobRejectedError);
  });
});
