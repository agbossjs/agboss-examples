import {
  ChannelInterpretation,
  ChannelOutcome,
  StepError,
  type ChannelAsk,
} from "@agboss/core";
import {
  AutoApproveChannel,
  AutoRejectChannel,
  callTool,
  replyWith,
  replyWithInvalidAnswer,
  testAgent,
  testUnit,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { CheckBudgetRaiseAction } from "../../src/actions/check-budget-raise.action.js";
import { BudgetCheckAgent } from "../../src/agents/budget-check/budget-check.agent.js";
import { ComplianceReviewAgent } from "../../src/agents/compliance-review/compliance-review.agent.js";
import { LegalReviewAgent } from "../../src/agents/legal-review/legal-review.agent.js";
import { PriceBenchmarkAgent } from "../../src/agents/price-benchmark/price-benchmark.agent.js";
import { PurchaseOrderAgent } from "../../src/agents/purchase-order/purchase-order.agent.js";
import { PurchaseApplicationDailyBudget } from "../../src/budgets/application-daily.budget.js";
import { PurchaseExecutionBudget } from "../../src/budgets/execution.budget.js";
import { PurchaseTenantDailyBudget } from "../../src/budgets/tenant-daily.budget.js";
import { BudgetOwnerReplyInterpreter } from "../../src/channel-interpreters/budget-owner/budget-owner.channel-interpreter.js";
import { BudgetOwnerExternalTask } from "../../src/channels/budget-owner.external-task.js";
import { ConsoleApproverChannel } from "../../src/channels/console-approver.channel.js";
import { InboxBudgetOwnerChannel } from "../../src/channels/inbox-budget-owner.channel.js";
import { PurchaseApproverToolApproval } from "../../src/channels/purchase-approver.tool-approval.js";
import { BudgetCheckDto } from "../../src/dto/budget-check.dto.js";
import { BudgetRaisedDto } from "../../src/dto/budget-raised.dto.js";
import { BudgetRaiseRequestDto } from "../../src/dto/budget-raise-request.dto.js";
import { ComplianceReviewDto } from "../../src/dto/compliance-review.dto.js";
import { LegalReviewDto } from "../../src/dto/legal-review.dto.js";
import { PriceBenchmarkDto } from "../../src/dto/price-benchmark.dto.js";
import { PurchaseOrderDto } from "../../src/dto/purchase-order.dto.js";
import { ApproverInbox } from "../../src/services/approver-inbox.service.js";
import { BudgetOwnerInbox } from "../../src/services/budget-owner-inbox.service.js";
import { PlacePurchaseOrderTool } from "../../src/tools/place-purchase-order.tool.js";
import {
  BUDGET_OK,
  COMPLIANCE_OK,
  LAPTOP_ORDER,
  LAPTOPS,
  LEGAL_CLEARED,
  PRICE_FAIR,
} from "../support/reviews.js";

describe("10-quorum-groups-and-replies — Agents, Action, Channels, Interpreter & Budgets", () => {
  it("CheckBudgetRaiseAction raises the line when limit >= amount and loops back when limit < amount", async () => {
    const runAction = testUnit(CheckBudgetRaiseAction);
    const request = { budgetLine: "OPEX-IT-2026", amountUsd: 1_500, requester: "Dana" };

    const raised = await runAction({ request, answer: { limitUsd: 2_000 } });
    expect(raised.output).toBeInstanceOf(BudgetRaisedDto);
    expect(raised.output).toMatchObject({
      budgetLine: "OPEX-IT-2026",
      amountUsd: 1_500,
      limitUsd: 2_000,
    });

    const insufficient = await runAction({ request, answer: { limitUsd: 500 } });
    expect(insufficient.output).toBeInstanceOf(BudgetRaiseRequestDto);
    expect(insufficient.output).toMatchObject(request);
  });

  it("LegalReviewAgent, ComplianceReviewAgent, PriceBenchmarkAgent, and BudgetCheckAgent emit typed DTOs and reject invalid answers", async () => {
    const legalAgent = await testAgent(LegalReviewAgent);
    try {
      const ok = await legalAgent.run(
        { request: LAPTOPS },
        { model: replyWith(LegalReviewDto, LEGAL_CLEARED) },
      );
      expect(ok.answer).toEqual(LEGAL_CLEARED);
      await expect(
        legalAgent.run(
          { request: LAPTOPS },
          {
            model: [
              replyWithInvalidAnswer(LegalReviewDto, { isCleared: "yes" }),
              replyWithInvalidAnswer(LegalReviewDto, { isCleared: "yes" }),
              replyWithInvalidAnswer(LegalReviewDto, { isCleared: "yes" }),
            ],
          },
        ),
      ).rejects.toThrow(StepError.AgentAnswerInvalid);
    } finally {
      await legalAgent.close();
    }

    const complianceAgent = await testAgent(ComplianceReviewAgent);
    try {
      const ok = await complianceAgent.run(
        { request: LAPTOPS },
        { model: replyWith(ComplianceReviewDto, COMPLIANCE_OK) },
      );
      expect(ok.answer).toEqual(COMPLIANCE_OK);
    } finally {
      await complianceAgent.close();
    }

    const priceAgent = await testAgent(PriceBenchmarkAgent);
    try {
      const ok = await priceAgent.run(
        { request: LAPTOPS },
        { model: replyWith(PriceBenchmarkDto, PRICE_FAIR) },
      );
      expect(ok.answer).toEqual(PRICE_FAIR);
    } finally {
      await priceAgent.close();
    }

    const budgetAgent = await testAgent(BudgetCheckAgent);
    try {
      const ok = await budgetAgent.run(
        { request: LAPTOPS },
        { model: replyWith(BudgetCheckDto, BUDGET_OK) },
      );
      expect(ok.answer).toEqual(BUDGET_OK);
    } finally {
      await budgetAgent.close();
    }
  });

  it("PurchaseOrderAgent places approved orders and skips declined orders", async () => {
    const orderInput = {
      request: LAPTOPS,
      legal: LEGAL_CLEARED,
      compliance: COMPLIANCE_OK,
    };

    const approvedAgent = await testAgent(PurchaseOrderAgent, {
      channels: [AutoApproveChannel.for(PurchaseApproverToolApproval)],
    });
    try {
      const placed = await approvedAgent.run(orderInput, {
        model: [
          callTool(PlacePurchaseOrderTool, LAPTOP_ORDER),
          replyWith(PurchaseOrderDto, {
            supplier: LAPTOPS.supplier,
            isOrdered: true,
            amountUsd: LAPTOPS.amountUsd,
            note: "PO placed",
          }),
        ],
      });
      expect(placed.answer).toMatchObject({ isOrdered: true, amountUsd: 1_200 });
      expect(placed.toolCalls).toHaveLength(1);
    } finally {
      await approvedAgent.close();
    }

    const rejectedAgent = await testAgent(PurchaseOrderAgent, {
      channels: [AutoRejectChannel.for(PurchaseApproverToolApproval)],
    });
    try {
      const declined = await rejectedAgent.run(orderInput, {
        model: [
          callTool(PlacePurchaseOrderTool, LAPTOP_ORDER),
          replyWith(PurchaseOrderDto, {
            supplier: LAPTOPS.supplier,
            isOrdered: false,
            amountUsd: 0,
            note: "Approver declined",
          }),
        ],
      });
      expect(declined.answer).toMatchObject({ isOrdered: false, amountUsd: 0 });
    } finally {
      await rejectedAgent.close();
    }
  });

  it("BudgetOwnerReplyInterpreter parses whole-dollar limits and 'no', and rejects shorthand '$2k'", async () => {
    const interpreter = new BudgetOwnerReplyInterpreter();
    const ask = { budgetLine: "OPEX-IT-2026", amountUsd: 1_500, requester: "Dana" };

    const readRole = testUnit(BudgetOwnerExternalTask);
    const ok = await readRole({ ask, reply: "fine, up to $2,000" });
    expect(ok.output).toEqual({ isUnderstood: true, answer: { limitUsd: 2_000 } });

    const refused = await readRole({ ask, reply: "no, freeze that line" });
    expect(refused.output).toEqual({ isUnderstood: true, answer: { limitUsd: 0 } });

    const shorthand = await readRole({ ask, reply: "up to $2k" });
    expect(shorthand.output).toMatchObject({ isUnderstood: false });
    expect(interpreter.interpret({ ask, reply: "🤷" })).toEqual(
      ChannelInterpretation.notUnderstood('"🤷" names no limit'),
    );
  });

  it("ConsoleApproverChannel and InboxBudgetOwnerChannel post asks to SQLite inboxes and propagate failures", async () => {
    const approverRunner = testUnit(ConsoleApproverChannel);
    const approvalAsk = {
      pauseId: "pause-po-1",
      input: LAPTOP_ORDER,
    } as unknown as ChannelAsk<PurchaseApproverToolApproval>;
    const sentApproval = await approverRunner.run((ch) => ch.send(approvalAsk));
    expect(sentApproval.output).toEqual(ChannelOutcome.awaitReply());
    expect(approverRunner.get(ApproverInbox).latest()).toEqual({
      pauseId: "pause-po-1",
      ...LAPTOP_ORDER,
    });

    const failingApproverRunner = testUnit(ConsoleApproverChannel);
    failingApproverRunner.mockService(ApproverInbox).post.mockRejectedValue(new Error("inbox down"));
    await expect(failingApproverRunner.run((ch) => ch.send(approvalAsk))).rejects.toThrow(
      "inbox down",
    );

    const ownerRunner = testUnit(InboxBudgetOwnerChannel);
    const ownerAsk = {
      pauseId: "pause-bo-1",
      input: { budgetLine: "OPEX-IT-2026", amountUsd: 1_500, requester: "Dana" },
    } as unknown as ChannelAsk<BudgetOwnerExternalTask>;
    const sentOwner = await ownerRunner.run((ch) => ch.send(ownerAsk));
    expect(sentOwner.output).toEqual(ChannelOutcome.awaitReply());
    expect(ownerRunner.get(BudgetOwnerInbox).posted()).toEqual({
      count: 1,
      latestPauseId: "pause-bo-1",
    });
  });

  it("PurchaseApplicationDailyBudget, PurchaseTenantDailyBudget, and PurchaseExecutionBudget enforce caps", async () => {
    const appCap = await testUnit(PurchaseApplicationDailyBudget).run((b) => b.maxSpend());
    const tenantCap = await testUnit(PurchaseTenantDailyBudget).run((b) => b.maxSpend());
    const execCap = await testUnit(PurchaseExecutionBudget).run((b) => b.maxSpend());

    expect(appCap.output).toEqual(usd(2));
    expect(tenantCap.output).toEqual(usd(1));
    expect(execCap.output).toEqual(usd(0.05));
    expect(execCap.output).toBeLessThan(tenantCap.output);
  });
});
