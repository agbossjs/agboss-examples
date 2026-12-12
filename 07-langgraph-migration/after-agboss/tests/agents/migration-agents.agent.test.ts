import { ChannelOutcome, StepError, type ChannelAsk } from "@agboss/core";
import {
  AutoApproveChannel,
  callTool,
  replyWith,
  replyWithInvalidAnswer,
  testAgent,
  testUnit,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { OrderResearcherAgent } from "../../src/agents/order-researcher/order-researcher.agent.js";
import { RefundSignOffAgent } from "../../src/agents/refund-sign-off/refund-sign-off.agent.js";
import { ReplyEditorAgent } from "../../src/agents/reply-editor/reply-editor.agent.js";
import { ReplyReviewerAgent } from "../../src/agents/reply-reviewer/reply-reviewer.agent.js";
import { ReplyWriterAgent } from "../../src/agents/reply-writer/reply-writer.agent.js";
import { ResearchPlannerAgent } from "../../src/agents/research-planner/research-planner.agent.js";
import { SupportApplicationBudget } from "../../src/budgets/support-application.budget.js";
import { SupportExecutionBudget } from "../../src/budgets/support-execution.budget.js";
import { SupportTenantBudget } from "../../src/budgets/support-tenant.budget.js";
import { RefundSignOffToolApproval } from "../../src/channels/refund-sign-off.tool-approval.js";
import { SupervisorQueueRefundSignOffChannel } from "../../src/channels/supervisor-queue-refund-sign-off.channel.js";
import { ChangesRequestedDto } from "../../src/dto/changes-requested.dto.js";
import { RefundIssuedDto } from "../../src/dto/refund-issued.dto.js";
import { ReplyApprovedDto } from "../../src/dto/reply-approved.dto.js";
import { ReplyDraftDto } from "../../src/dto/reply-draft.dto.js";
import { ResearchFindingDto } from "../../src/dto/research-finding.dto.js";
import { ResearchQuestionDto } from "../../src/dto/research-question.dto.js";
import { OrderBookService } from "../../src/services/order-book.service.js";
import { RefundApiService } from "../../src/services/refund-api.service.js";
import { SupervisorQueueService } from "../../src/services/supervisor-queue.service.js";
import { IssueSignedOffRefundTool } from "../../src/tools/issue-signed-off-refund.tool.js";
import { OrderLookupTool } from "../../src/tools/order-lookup.tool.js";

const REQUEST = {
  orderId: "ORD-7",
  customerId: "CUST-7",
  customerEmail: "alice@example.com",
  message: "My package arrived 4 days late.",
} as const;

describe("07-langgraph-migration — Agents, Budgets, Services & Sign-Off Channel", () => {
  it("ResearchPlannerAgent and OrderResearcherAgent plan and look up order facts", async () => {
    const planner = await testAgent(ResearchPlannerAgent);
    try {
      const planned = await planner.run(
        { request: REQUEST },
        {
          model: replyWith(ResearchQuestionDto, [
            { question: "Was order ORD-7 delivered late?" },
          ]),
        },
      );
      expect(planned.answer).toEqual([{ question: "Was order ORD-7 delivered late?" }]);
    } finally {
      await planner.close();
    }

    const researcher = await testAgent(OrderResearcherAgent, {
      components: [OrderBookService],
    });
    try {
      const researched = await researcher.run(
        {
          question: { question: "Was order ORD-7 delivered late?" },
          request: REQUEST,
        },
        {
          model: [
            callTool(OrderLookupTool, { orderId: "ORD-7" }),
            replyWith(ResearchFindingDto, {
              question: "Was order ORD-7 delivered late?",
              answer: "Delivered 4 days late; eligible for 1500 cents shipping refund.",
            }),
          ],
        },
      );
      expect(researched.answer).toEqual({
        question: "Was order ORD-7 delivered late?",
        answer: "Delivered 4 days late; eligible for 1500 cents shipping refund.",
      });
      expect(researched.toolCalls).toHaveLength(1);
    } finally {
      await researcher.close();
    }
  });

  it("ReplyWriterAgent, ReplyReviewerAgent, and ReplyEditorAgent handle draft/critique revisions and invalid answers", async () => {
    const writer = await testAgent(ReplyWriterAgent);
    try {
      const firstDraft = await writer.run(
        {
          request: REQUEST,
          findings: [{ question: "Late?", answer: "4 days late, 1500 cents." }],
        },
        {
          model: replyWith(ReplyDraftDto, {
            text: "Sorry for the delay; refunding $15.00.",
            refundCents: 1500,
          }),
        },
      );
      expect(firstDraft.answer).toEqual({
        text: "Sorry for the delay; refunding $15.00.",
        refundCents: 1500,
      });

      await expect(
        writer.run(
          { request: REQUEST, findings: [] },
          {
            model: [
              replyWithInvalidAnswer(ReplyDraftDto, { text: "Bad", refundCents: -5 }),
              replyWithInvalidAnswer(ReplyDraftDto, { text: "Bad", refundCents: -5 }),
              replyWithInvalidAnswer(ReplyDraftDto, { text: "Bad", refundCents: -5 }),
            ],
          },
        ),
      ).rejects.toBeInstanceOf(StepError.AgentAnswerInvalid);
    } finally {
      await writer.close();
    }

    const reviewer = await testAgent(ReplyReviewerAgent);
    try {
      const changes = await reviewer.run(
        {
          draft: {
            current: { text: "Draft v1", refundCents: 1500 },
            previous: [],
          },
          findings: [{ question: "Late?", answer: "4 days late." }],
        },
        {
          model: replyWith(ChangesRequestedDto, { notes: "State order ID ORD-7 explicitly." }),
        },
      );
      expect(changes.variant).toBe("ChangesRequestedDto");

      const approved = await reviewer.run(
        {
          draft: {
            current: { text: "Draft v2 for ORD-7", refundCents: 1500 },
            previous: [{ text: "Draft v1", refundCents: 1500 }],
          },
          findings: [{ question: "Late?", answer: "4 days late." }],
        },
        {
          model: replyWith(ReplyApprovedDto, { note: "Clear and accurate" }),
        },
      );
      expect(approved.variant).toBe("ReplyApprovedDto");
    } finally {
      await reviewer.close();
    }

    const editor = await testAgent(ReplyEditorAgent);
    try {
      const revised = await editor.run(
        {
          draft: { text: "Draft v1", refundCents: 1500 },
          changes: { notes: "State order ID ORD-7 explicitly." },
        },
        {
          model: replyWith(ReplyDraftDto, {
            text: "Order ORD-7 refund of $15.00 approved.",
            refundCents: 1500,
          }),
        },
      );
      expect(revised.answer).toEqual({
        text: "Order ORD-7 refund of $15.00 approved.",
        refundCents: 1500,
      });
    } finally {
      await editor.close();
    }
  });

  it("RefundSignOffAgent executes IssueSignedOffRefundTool and handles tool timeouts", async () => {
    const signOff = await testAgent(RefundSignOffAgent, {
      components: [RefundApiService],
      channels: [AutoApproveChannel.for(RefundSignOffToolApproval)],
    });
    try {
      const okRun = await signOff.run(
        {
          request: REQUEST,
          draft: { text: "Refunding $250.00", refundCents: 25000 },
        },
        {
          ownerId: "CUST-7",
          model: [
            callTool(IssueSignedOffRefundTool, { orderId: "ORD-7", amountCents: 25000 }),
            replyWith(RefundIssuedDto, { refundId: "refund-ORD-7-25000" }),
          ],
        },
      );
      expect(okRun.answer).toEqual({ refundId: "refund-ORD-7-25000" });
    } finally {
      await signOff.close();
    }

    const timeoutSignOff = await testAgent(RefundSignOffAgent, {
      components: [RefundApiService],
      channels: [AutoApproveChannel.for(RefundSignOffToolApproval)],
    });
    try {
      timeoutSignOff.mockTool(IssueSignedOffRefundTool).thenFail(ToolFailure.Timeout);
      const fallback = await timeoutSignOff.run(
        {
          request: REQUEST,
          draft: { text: "Refunding $250.00", refundCents: 25000 },
        },
        {
          ownerId: "CUST-7",
          model: [
            callTool(IssueSignedOffRefundTool, { orderId: "ORD-7", amountCents: 25000 }),
            replyWith(RefundIssuedDto, { refundId: "deferred-timeout" }),
          ],
        },
      );
      expect(fallback.answer).toEqual({ refundId: "deferred-timeout" });
    } finally {
      await timeoutSignOff.close();
    }
  });

  it("verifies Budgets, OrderBookService, RefundApiService, and SupervisorQueueRefundSignOffChannel", async () => {
    expect((await testUnit(SupportApplicationBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(10),
    );
    expect((await testUnit(SupportTenantBudget).run((b) => b.maxSpend())).output).toEqual(usd(2));
    expect((await testUnit(SupportExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.2),
    );

    expect(await new OrderBookService().factsOf("ORD-7")).toContain("order ORD-7");
    expect(await new RefundApiService().issue("ORD-7", 1500, "idem-1")).toBe(
      "refund-ORD-7-1500-idem-1",
    );

    const channel = testUnit(SupervisorQueueRefundSignOffChannel, {
      services: [SupervisorQueueService],
    });
    const sent = await channel.run((c) =>
      c.send({
        pauseId: "pause-sup-1",
        input: { orderId: "ORD-7", amountCents: 25000 },
      } as ChannelAsk<RefundSignOffToolApproval>),
    );
    expect(sent.output).toEqual(ChannelOutcome.awaitReply());
  });
});
