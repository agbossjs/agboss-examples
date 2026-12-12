import { callTool, replyWith, testAgent, ToolFailure } from "@agboss/core/testing";
import { describe, expect, it } from "vitest";
import { QuoteAdvisorAgent } from "../../../src/agents/quote-advisor/quote-advisor.agent.js";
import { SupportReplyDto } from "../../../src/dto/support-reply.dto.js";
import { CalculateQuoteTool } from "../../../src/tools/calculate-quote.tool.js";
import { HelloAgbossWorkflow } from "../../../src/workflows/hello-agboss/hello-agboss.workflow.js";

describe("QuoteAdvisorAgent", () => {
  it("calls CalculateQuoteTool and returns a structured SupportReplyDto", async () => {
    const agent = await testAgent(QuoteAdvisorAgent, { workflow: HelloAgbossWorkflow });
    try {
      agent.mockTool(CalculateQuoteTool).thenReturn({
        tier: "pro",
        seats: 10,
        monthlyTotalUsd: 671.5,
        volumeDiscountApplied: true,
        currency: "USD",
      });
      agent.mockModel().thenReturn(
        callTool(CalculateQuoteTool, { tier: "pro", seats: 10 }),
        replyWith(SupportReplyDto, {
          handledBy: "pricing",
          answer: "10 Pro seats cost $671.50/month with volume discount.",
          quotedMonthlyUsd: 671.5,
        }),
      );

      const run = await agent.run({
        inquiry: {
          customerId: "cust-10",
          question: "Quote 10 Pro seats",
          seats: 10,
        },
      });

      expect(run.toolCalls).toHaveLength(1);
      expect(run.answer).toEqual({
        handledBy: "pricing",
        answer: "10 Pro seats cost $671.50/month with volume discount.",
        quotedMonthlyUsd: 671.5,
      });
    } finally {
      await agent.close();
    }
  });

  it("recovers cleanly when CalculateQuoteTool fails on first call", async () => {
    const agent = await testAgent(QuoteAdvisorAgent, { workflow: HelloAgbossWorkflow });
    try {
      agent.mockTool(CalculateQuoteTool).thenFail(ToolFailure.Timeout);
      agent.mockModel().thenReturn(
        callTool(CalculateQuoteTool, { tier: "pro", seats: 5 }),
        replyWith(SupportReplyDto, {
          handledBy: "pricing",
          answer: "The pricing catalog is temporarily unavailable.",
          quotedMonthlyUsd: 0,
        }),
      );

      const run = await agent.run({
        inquiry: {
          customerId: "cust-11",
          question: "Quote 5 Pro seats",
          seats: 5,
        },
      });

      expect(run.toolCalls).toHaveLength(1);
      expect(run.answer).toMatchObject({ handledBy: "pricing", quotedMonthlyUsd: 0 });
    } finally {
      await agent.close();
    }
  });
});
