import { ToolCallStatus } from "@agboss/core";
import {
  callTool,
  replyWith,
  testAgent,
  testUnit,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { CohereClientV2 } from "cohere-ai";
import { describe, expect, it } from "vitest";
import { BriefingAgent } from "../src/agents/briefing.agent.js";
import { HandbookAgent } from "../src/agents/handbook.agent.js";
import { HandbookApplicationDailyBudget } from "../src/budgets/application-daily.budget.js";
import { HandbookExecutionBudget } from "../src/budgets/execution.budget.js";
import { HandbookTenantDailyBudget } from "../src/budgets/tenant-daily.budget.js";
import { ANSWER, HANDBOOK } from "../src/rag/handbook.data.js";
import { CohereReranker, USD_PER_SEARCH_UNIT } from "../src/rerankers/cohere.reranker.js";
import { CohereClientService } from "../src/services/cohere-client.service.js";
import { CohereRerankStub } from "../src/stub/cohere-rerank.stub.js";
import { SearchHandbookTool } from "../src/tools/search-handbook.tool.js";
import { cohereStubForFile } from "./support/cohere-stub.js";

const stub = cohereStubForFile();

describe("13-rag-reranking — Agents, Reranker, Client Service & Budgets", () => {
  it("BriefingAgent injects reranked context and falls back cleanly on 503", async () => {
    const agent = await testAgent(BriefingAgent, { allowNetwork: ["127.0.0.1"] });
    try {
      const ok = await agent.run("When does a new engineer join on-call?", {
        model: replyWith(`After the third month [${ANSWER.source}].`),
      });
      expect(ok.output).toContain(ANSWER.source);
      expect(ok.retrievals[0]?.results[0]?.source).toBe(ANSWER.source);

      stub.failNext(503, 2);
      const fallback = await agent.run("When does a new engineer join on-call?", {
        model: replyWith("Fallback handbook summary."),
      });
      expect(fallback.output).toBe("Fallback handbook summary.");
      expect(fallback.retrievals[0]?.results.map((r) => r.source)).toEqual(
        HANDBOOK.slice(0, 3).map((p) => p.source),
      );
    } finally {
      await agent.close();
    }
  });

  it("HandbookAgent searches via SearchHandbookTool and handles tool timeouts", async () => {
    const agent = await testAgent(HandbookAgent, { allowNetwork: ["127.0.0.1"] });
    try {
      const ok = await agent.run("When does a new engineer join on-call?", {
        model: [
          callTool(SearchHandbookTool, { query: "When does a new engineer join on-call?" }),
          replyWith(`After the third month [${ANSWER.source}].`),
        ],
      });
      expect(ok.output).toContain(ANSWER.source);
      expect(ok.toolCalls[0]?.status).toBe(ToolCallStatus.Succeeded);
    } finally {
      await agent.close();
    }

    const timeoutAgent = await testAgent(HandbookAgent, { allowNetwork: ["127.0.0.1"] });
    try {
      timeoutAgent.mockTool(SearchHandbookTool).thenFail(ToolFailure.Timeout);
      const degraded = await timeoutAgent.run("When does a new engineer join on-call?", {
        model: [
          callTool(SearchHandbookTool, { query: "When does a new engineer join on-call?" }),
          replyWith("Search timed out."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toBe("Search timed out.");
    } finally {
      await timeoutAgent.close();
    }
  });

  it("CohereReranker reorders candidates, computes search-unit cost, and rejects on 503", async () => {
    const inProcessStub = new CohereRerankStub();
    const client = new CohereClientV2({
      token: "offline-stub",
      fetch: inProcessStub.fetch,
      maxRetries: 0,
    });
    const reranker = new CohereReranker({ client });
    const candidates = [
      { source: "near-miss", text: "On-call rotation swaps happen weekly.", score: 0.9 },
      {
        source: "onboarding-answer",
        text: "A new engineer joins on-call after the third month.",
        score: 0.2,
      },
    ];

    const reranked = await reranker.rerank(
      "When does a new engineer join on-call?",
      candidates,
      { topK: 2, signal: new AbortController().signal, tenantId: "tenant-a" },
    );
    expect(reranked.results[0]?.source).toBe("onboarding-answer");
    expect(reranked.costUsd).toEqual(usd(USD_PER_SEARCH_UNIT));

    inProcessStub.failNext(503, 1);
    await expect(
      reranker.rerank("When does a new engineer join on-call?", candidates, {
        topK: 2,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
  });

  it("CohereClientService builds CohereClientV2 with optional baseUrl and default offline token", () => {
    const withBaseUrl = new CohereClientService({
      apiKey: undefined,
      baseUrl: "http://127.0.0.1:9999",
    });
    expect(withBaseUrl.client).toBeInstanceOf(CohereClientV2);

    const withDefaults = new CohereClientService();
    expect(withDefaults.client).toBeInstanceOf(CohereClientV2);
  });

  it("Budgets enforce application, tenant, and execution ceilings", async () => {
    expect(
      (await testUnit(HandbookApplicationDailyBudget).run((b) => b.maxSpend())).output,
    ).toEqual(usd(1));
    expect((await testUnit(HandbookTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.5),
    );
    expect((await testUnit(HandbookExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.01),
    );
  });
});
