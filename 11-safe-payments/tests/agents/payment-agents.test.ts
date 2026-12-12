import { DatabaseSync } from "node:sqlite";
import { ChannelOutcome, ToolCallStatus, type ChannelAsk } from "@agboss/core";
import { SqliteConnection } from "@agboss/core/stores";
import {
  AutoApproveChannel,
  AutoRejectChannel,
  callTool,
  replyWith,
  testAgent,
  testService,
  testUnit,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { ApprovalAgent } from "../../src/agents/approval/approval.agent.js";
import { PaymentAgent } from "../../src/agents/payment/payment.agent.js";
import { SecureCheckoutAgent } from "../../src/agents/secure-checkout/secure-checkout.agent.js";
import { PaymentsApplicationDailyBudget } from "../../src/budgets/application-daily.budget.js";
import { PaymentsExecutionBudget } from "../../src/budgets/execution.budget.js";
import { PaymentsTenantDailyBudget } from "../../src/budgets/tenant-daily.budget.js";
import { ApprovalInboxChannel } from "../../src/channels/approval-inbox.channel.js";
import { AwaitedOutcomeChannel } from "../../src/channels/awaited-outcome.channel.js";
import { CheckoutApprovalToolApproval } from "../../src/channels/checkout-approval.tool-approval.js";
import { ThreeDsOutcomeToolApproval } from "../../src/channels/three-ds-outcome.tool-approval.js";
import { PaymentAuditObserver } from "../../src/observers/payment-audit.observer.js";
import { OrderBookLookupRepository } from "../../src/repositories/order-book-lookup.repository.js";
import { OrderBookRepository } from "../../src/repositories/order-book.repository.js";
import { OnCallLogService } from "../../src/services/on-call-log.service.js";
import { ChargeOwnershipError } from "../../src/errors/charge-ownership.error.js";
import { SafePaymentsDatabaseStorage } from "../../src/storages/safe-payments.database-storage.js";
import { ApprovedChargeTool } from "../../src/tools/approved-charge.tool.js";
import { ChargeOrderTool } from "../../src/tools/charge-order.tool.js";
import { ConfirmSecurePaymentTool } from "../../src/tools/confirm-secure-payment.tool.js";
import { CreateSecurePaymentTool } from "../../src/tools/create-secure-payment.tool.js";

const PAYMENT = {
  orderId: "ord-1",
  chargeId: "ch-1",
  amountCents: 2_500,
  refundableCents: 2_500,
  status: "succeeded",
};

function memorySqliteConnection(): SqliteConnection {
  const database = new DatabaseSync(":memory:");
  return {
    database,
    ensureSchema(_name: string, ddl: string): void {
      database.exec(ddl);
    },
  } as unknown as SqliteConnection;
}

describe("11-safe-payments — Agents, Channels, Budgets, Observer & Lookup Repository", () => {
  it("PaymentAgent charges an order and handles tool timeouts", async () => {
    const agent = await testAgent(PaymentAgent, {
      storage: SafePaymentsDatabaseStorage,
    });
    try {
      agent.mockTool(ChargeOrderTool).thenReturn(PAYMENT);
      const ok = await agent.run("Pay order ord-1", {
        model: [
          callTool(ChargeOrderTool, { orderId: "ord-1", amountCents: 2_500 }),
          replyWith("Order ord-1 is paid."),
        ],
      });
      expect(ok.output).toBe("Order ord-1 is paid.");
      expect(ok.toolCalls[0]?.status).toBe(ToolCallStatus.Succeeded);
    } finally {
      await agent.close();
    }

    const failingAgent = await testAgent(PaymentAgent, {
      storage: SafePaymentsDatabaseStorage,
    });
    try {
      failingAgent.mockTool(ChargeOrderTool).thenFail(ToolFailure.Timeout);
      const degraded = await failingAgent.run("Pay order ord-1", {
        model: [
          callTool(ChargeOrderTool, { orderId: "ord-1", amountCents: 2_500 }),
          replyWith("Payment timed out; please retry."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toContain("timed out");
    } finally {
      await failingAgent.close();
    }
  });

  it("ApprovalAgent and SecureCheckoutAgent handle approved and rejected pauses", async () => {
    const approved = await testAgent(ApprovalAgent, {
      storage: SafePaymentsDatabaseStorage,
      channels: [AutoApproveChannel.for(CheckoutApprovalToolApproval)],
    });
    try {
      approved.mockTool(ApprovedChargeTool).thenReturn(PAYMENT);
      const res = await approved.run("Pay large order", {
        model: [
          callTool(ApprovedChargeTool, { orderId: "ord-1", amountCents: 2_500 }),
          replyWith("Approved and paid."),
        ],
      });
      expect(res.output).toBe("Approved and paid.");
    } finally {
      await approved.close();
    }

    const rejected = await testAgent(ApprovalAgent, {
      storage: SafePaymentsDatabaseStorage,
      channels: [AutoRejectChannel.for(CheckoutApprovalToolApproval)],
    });
    try {
      const res = await rejected.run("Pay large order", {
        model: [
          callTool(ApprovedChargeTool, { orderId: "ord-1", amountCents: 2_500 }),
          replyWith("Customer declined."),
        ],
      });
      expect(res.output).toBe("Customer declined.");
    } finally {
      await rejected.close();
    }

    const secure = await testAgent(SecureCheckoutAgent, {
      storage: SafePaymentsDatabaseStorage,
      channels: [AutoApproveChannel.for(ThreeDsOutcomeToolApproval)],
    });
    try {
      secure.mockTool(CreateSecurePaymentTool).thenReturn({ ...PAYMENT, status: "requires_action" });
      secure.mockTool(ConfirmSecurePaymentTool).thenReturn(PAYMENT);
      const res = await secure.run("Pay 3DS order", {
        model: [
          callTool(CreateSecurePaymentTool, { orderId: "ord-1", amountCents: 2_500 }),
          callTool(ConfirmSecurePaymentTool, { orderId: "ord-1", amountCents: 2_500 }),
          replyWith("3DS payment confirmed."),
        ],
      });
      expect(res.output).toBe("3DS payment confirmed.");
      expect(res.toolCalls).toHaveLength(2);
    } finally {
      await secure.close();
    }
  });

  it("ApprovalInboxChannel, AwaitedOutcomeChannel, OrderBookLookupRepository, OnCallLogService, PaymentAuditObserver, and Budgets work", async () => {
    const inbox = await testUnit(ApprovalInboxChannel).run((ch) => ch.send());
    expect(inbox.output).toEqual(ChannelOutcome.awaitReply());

    const conn = memorySqliteConnection();
    const repo = new OrderBookRepository(conn);
    const lookup = new OrderBookLookupRepository(conn);
    conn.database
      .prepare(
        "INSERT INTO orders (tenant_id, order_id, status, charge_id, held_cents) VALUES ('default', 'ord-1', 'paid', 'ch-1', 2500)",
      )
      .run();
    expect(() => { lookup.assertOrdersCharge("default", "ord-1", "ch-1"); }).not.toThrow();
    expect(() => { lookup.assertOrdersCharge("default", "ord-1", "ch-other"); }).toThrow(
      ChargeOwnershipError,
    );

    const outcomeChannel = new AwaitedOutcomeChannel(repo, { tenantId: "default" } as never);
    const outcomeRes = await outcomeChannel.send({
      pauseId: "pause-3ds-1",
      input: { orderId: "ord-1", amountCents: 2_500 },
    } as unknown as ChannelAsk<ThreeDsOutcomeToolApproval>);
    expect(outcomeRes).toEqual(ChannelOutcome.awaitReply());
    expect(repo.awaitedOutcomes("default", "ord-1")).toEqual(["pause-3ds-1"]);

    const logService = new OnCallLogService();
    expect(logService.write("alert line")).toBe("alert line");

    const observerRunner = testService(PaymentAuditObserver);
    const mockLog = observerRunner.mockService(OnCallLogService);
    mockLog.write.mockImplementation((line: string) => line);
    await observerRunner.run((obs) => {
      obs.onIdempotencyRun({ name: "book-charge", outcome: "ran", token: 1 } as never);
    });
    expect(mockLog.write.mock.calls).toEqual([["idempotent write book-charge ran at token 1"]]);

    expect(
      (await testUnit(PaymentsApplicationDailyBudget).run((b) => b.maxSpend())).output,
    ).toEqual(usd(1));
    expect((await testUnit(PaymentsTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(1),
    );
    expect((await testUnit(PaymentsExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.01),
    );
  });
});
