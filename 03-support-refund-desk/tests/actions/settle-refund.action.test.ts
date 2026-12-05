import { testUnit } from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import {
  SettleEscalatedRefundAction,
  SettleRefundAction,
} from "../../src/actions/settle-refund.action.js";
import { SupportAppDailyBudget } from "../../src/budgets/support-app-daily.budget.js";
import { SupportExecutionBudget } from "../../src/budgets/support-execution.budget.js";
import { SupportTenantDailyBudget } from "../../src/budgets/support-tenant-daily.budget.js";
import { SupportTenantContext } from "../../src/contexts/support-tenant.context.js";
import { RefundRefusedError } from "../../src/errors/refund-refused.error.js";
import {
  OrderBookService,
  resetRecordedToolOperations,
} from "../../src/services/order-book.service.js";
import { PolicyDriftCompactionService } from "../../src/services/policy-drift-compaction.service.js";
import { RefundLedgerService } from "../../src/services/refund-ledger.service.js";

describe("SettleRefundAction, SettleEscalatedRefundAction, Budgets & Ledger Services", () => {
  it("settles an approved refund and declines a rejected decision", async () => {
    resetRecordedToolOperations();
    const runSettle = testUnit(SettleRefundAction, {
      tenantContext: SupportTenantContext,
      tenant: { tenantId: "acme", maxAutoRefundUsd: 500 },
    });

    const approved = await runSettle({
      ask: {
        orderId: "ORD-1001",
        amountUsd: 180,
        customerEmail: "alice.synth@example.com",
        reason: "Customer return",
      },
      decision: { approved: true, comment: "Verified receipt" },
    });
    expect(approved.output).toMatchObject({
      orderId: "ORD-1001",
      status: "refunded",
      decidedBy: "approver",
      refundId: expect.stringMatching(/^REF-ORD-1001-\d+$/u) as unknown,
    });

    const declined = await runSettle({
      ask: {
        orderId: "ORD-1001",
        amountUsd: 180,
        customerEmail: "alice.synth@example.com",
        reason: "Customer return",
      },
      decision: { approved: false, comment: "Outside window" },
    });
    expect(declined.output).toEqual({
      orderId: "ORD-1001",
      status: "declined",
      decidedBy: "approver",
    });
  });

  it("settles an escalated senior-approver refund and enforces order invariants on failure paths", async () => {
    resetRecordedToolOperations();
    const runEscalated = testUnit(SettleEscalatedRefundAction, {
      tenantContext: SupportTenantContext,
      tenant: { tenantId: "acme", maxAutoRefundUsd: 500 },
    });

    const settled = await runEscalated({
      ask: {
        orderId: "ORD-1002",
        amountUsd: 1450,
        customerEmail: "alice.synth@example.com",
        reason: "High-value workstation return",
      },
      decision: { approved: true, comment: "Senior lead approved" },
    });
    expect(settled.output).toMatchObject({
      orderId: "ORD-1002",
      status: "refunded",
      decidedBy: "senior-approver",
    });

    await expect(
      runEscalated({
        ask: {
          orderId: "ORD-9999",
          amountUsd: 100,
          customerEmail: "alice.synth@example.com",
          reason: "Unknown order",
        },
        decision: { approved: true },
      }),
    ).rejects.toThrow(RefundRefusedError);

    await expect(
      runEscalated({
        ask: {
          orderId: "ORD-2001",
          amountUsd: 220,
          customerEmail: "eve.synth@globex.example",
          reason: "Cross-tenant attempt",
        },
        decision: { approved: true },
      }),
    ).rejects.toMatchObject({ refusal: "other-tenant", orderId: "ORD-2001" });

    await expect(
      runEscalated({
        ask: {
          orderId: "ORD-1001",
          amountUsd: 9999,
          customerEmail: "alice.synth@example.com",
          reason: "Over order total",
        },
        decision: { approved: true },
      }),
    ).rejects.toMatchObject({ refusal: "amount-over-order", orderId: "ORD-1001" });
  });

  it("RefundLedgerService deduplicates by idempotencyKey and PolicyDriftCompactionService marks v1.0 superseded", () => {
    resetRecordedToolOperations();
    const order = new OrderBookService().findById("ORD-1001");
    expect(order).toBeDefined();
    if (!order) return;

    const ledger = new RefundLedgerService();
    const first = ledger.issueRefund(order, order.customerEmail, 180, "idem-key-1");
    const duplicate = ledger.issueRefund(order, order.customerEmail, 180, "idem-key-1");
    expect(duplicate).toEqual(first);

    const compaction = new PolicyDriftCompactionService();
    const summaries = compaction.summarizeWithoutStalePolicy(
      "thread-42",
      [
        {
          start: "support-refund-workflow-start",
          input: { message: "Check ORD-1003 under old v1.0 policy" },
          finish: "support-refund-workflow-finish",
          output: { decision: "denied" },
        },
        {
          start: "support-refund-workflow-start",
          input: { message: "General question without order number" },
          finish: "support-refund-workflow-finish",
          output: { decision: "denied" },
        },
      ],
      ["[prior]"],
    );
    expect(summaries).toHaveLength(3);
    expect(summaries[0]).toBe("[prior]");
    expect(summaries[1]).toContain("order=ORD-1003");
    expect(summaries[1]).toContain("SUPERSEDED");
    expect(summaries[2]).toContain("order=unknown-order");
  });

  it("enforces daily application, daily tenant, and per-execution FinOps budget caps", async () => {
    const appBudget = testUnit(SupportAppDailyBudget);
    const tenantBudget = testUnit(SupportTenantDailyBudget);
    const execBudget = testUnit(SupportExecutionBudget);

    expect((await appBudget.run((b) => b.maxSpend())).output).toEqual(usd(50));
    expect((await tenantBudget.run((b) => b.maxSpend())).output).toEqual(usd(10));
    expect((await execBudget.run((b) => b.maxSpend())).output).toEqual(usd(1));
  });
});
