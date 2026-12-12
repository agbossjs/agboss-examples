/**
 * The recount's code steps and budgets on their own (`testUnit`): positive paths and the edges a
 * recount meets — an empty shelf, a failed shelf in the totals.
 */
import { testUnit } from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { CountShelfAction } from "../src/actions/count-shelf.action.js";
import { MarkShelfFailedAction } from "../src/actions/mark-shelf-failed.action.js";
import { SummarizeRecountAction } from "../src/actions/summarize-recount.action.js";
import { RecountAppDailyBudget } from "../src/budgets/recount-app-daily.budget.js";
import { RecountExecutionBudget } from "../src/budgets/recount-execution.budget.js";
import { RecountTenantDailyBudget } from "../src/budgets/recount-tenant-daily.budget.js";
import { shelvesOf } from "../src/shelves.js";

describe("CountShelfAction", () => {
  it("counts the items and the distinct codes of a shelf, on the instance that ran it", async () => {
    const [shelf] = shelvesOf("u", 5).slice(4);
    if (shelf === undefined) throw new Error("a shelf was made");

    const run = await testUnit(CountShelfAction)({ shelf });

    expect(run.output).toMatchObject({ shelfId: "u-4", items: 6, codes: 3 });
    expect(run.output.instanceId).not.toBe("");
  });

  it("an empty shelf has no items and no codes", async () => {
    const run = await testUnit(CountShelfAction)({ shelf: { shelfId: "empty", scans: [] } });

    expect(run.output).toMatchObject({ shelfId: "empty", items: 0, codes: 0 });
  });
});

describe("MarkShelfFailedAction and SummarizeRecountAction", () => {
  it("the failure path names the shelf whose count failed", async () => {
    const run = await testUnit(MarkShelfFailedAction)({ shelf: { shelfId: "bad", scans: ["x"] } });

    expect(run.output).toEqual({ shelfId: "bad" });
  });

  it("the totals count a counted shelf as counted, a failed one as not, and the distinct instances", async () => {
    const count = (shelfId: string, items: number, instanceId: string) => ({ shelfId, items, codes: 1, instanceId });
    const run = await testUnit(SummarizeRecountAction)({
      counts: [count("a", 2, "i1"), count("b", 3, "i1"), count("c", 4, "i2"), { shelfId: "d" }],
    });

    expect(run.output).toEqual({ shelves: 4, counted: 3, items: 9, instances: 2 });
  });

  it("a recount of no shelves totals zero", async () => {
    const run = await testUnit(SummarizeRecountAction)({ counts: [] });

    expect(run.output).toEqual({ shelves: 0, counted: 0, items: 0, instances: 0 });
  });
});

describe("the budgets", () => {
  it("cap the application's and the tenant's day and one execution", async () => {
    expect((await testUnit(RecountAppDailyBudget).run((budget) => budget.maxSpend())).output).toEqual(usd(10));
    expect((await testUnit(RecountTenantDailyBudget).run((budget) => budget.maxSpend())).output).toEqual(usd(5));
    expect((await testUnit(RecountExecutionBudget).run((budget) => budget.maxSpend())).output).toEqual(usd(1));
  });
});
