import { replyWith, replyWithInvalidAnswer, testAgent } from "@agboss/core/testing";
import { describe, expect, it } from "vitest";
import { SupportSpecialistAgent } from "../../../src/agents/support-specialist/support-specialist.agent.js";
import { SupportReplyDto } from "../../../src/dto/support-reply.dto.js";

describe("SupportSpecialistAgent", () => {
  it("renders prompt and returns validated SupportReplyDto", async () => {
    const agent = await testAgent(SupportSpecialistAgent);
    try {
      const rendered = await agent.renderPrompt({
        inquiry: {
          customerId: "cust-01",
          question: "How does AGBoss validate workflows?",
          seats: 1,
        },
      });
      expect(rendered.instructions.length).toBeGreaterThan(0);
      expect(rendered.message).toContain("How does AGBoss validate workflows?");

      const run = await agent.run(
        {
          inquiry: {
            customerId: "cust-01",
            question: "How does AGBoss validate workflows?",
            seats: 1,
          },
        },
        {
          model: replyWith(SupportReplyDto, {
            handledBy: "support",
            answer: "Via static path-scope analysis in `agboss check`.",
            quotedMonthlyUsd: 0,
          }),
        },
      );

      expect(run.answer).toEqual({
        handledBy: "support",
        answer: "Via static path-scope analysis in `agboss check`.",
        quotedMonthlyUsd: 0,
      });
    } finally {
      await agent.close();
    }
  });

  it("rejects malformed structured output when the model never produces valid DTO fields", async () => {
    const agent = await testAgent(SupportSpecialistAgent);
    try {
      agent
        .mockModel()
        .thenReturn(
          replyWithInvalidAnswer(SupportReplyDto, { handledBy: "invalid-role" }),
          replyWithInvalidAnswer(SupportReplyDto, { handledBy: "invalid-role" }),
          replyWithInvalidAnswer(SupportReplyDto, { handledBy: "invalid-role" }),
        );

      await expect(
        agent.run({
          inquiry: {
            customerId: "cust-02",
            question: "Broken output test",
            seats: 1,
          },
        }),
      ).rejects.toThrow();
    } finally {
      await agent.close();
    }
  });
});
