import { failWith, ModelFailure, replyWith, streamWith, testAgent } from "@agboss/core/testing";
import { StreamEventKind } from "@agboss/core";
import { describe, expect, it } from "vitest";
import { AnswerWriterAgent } from "../../../src/agents/answer-writer/answer-writer.agent.js";

describe("AnswerWriterAgent", () => {
  it("renders its instructions and streams plain-text deltas", async () => {
    const agent = await testAgent(AnswerWriterAgent);
    try {
      const prompt = await agent.renderPrompt("How do I reset my password?");
      expect(prompt.instructions.length).toBeGreaterThan(0);
      expect(prompt.message).toContain("How do I reset my password?");

      const stream = agent.stream("How do I reset my password?", {
        model: streamWith(["Open Settings ", "and click Reset."]),
      });
      const deltas: string[] = [];
      for await (const event of stream) {
        if (event.kind === StreamEventKind.TextDelta) {
          deltas.push(event.delta);
        }
      }
      const final = await stream.result;
      expect(deltas.length).toBeGreaterThanOrEqual(2);
      expect(deltas.join("")).toBe("Open Settings and click Reset.");
      expect(final.output).toBe("Open Settings and click Reset.");
    } finally {
      await agent.close();
    }
  });

  it("surfaces model failures deterministically", async () => {
    const agent = await testAgent(AnswerWriterAgent);
    try {
      await expect(
        agent.run("Help", {
          model: [replyWith(""), failWith(ModelFailure.ServerError)].slice(1),
        }),
      ).rejects.toThrow();
    } finally {
      await agent.close();
    }
  });
});
