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
import { ChunkWorkerAgent } from "../../src/agents/chunk-worker/chunk-worker.agent.js";
import { ShardAnalyzerAgent } from "../../src/agents/shard-analyzer/shard-analyzer.agent.js";
import { ClusterAppDailyBudget } from "../../src/budgets/cluster-app-daily.budget.js";
import { ClusterExecutionBudget } from "../../src/budgets/cluster-execution.budget.js";
import { ClusterTenantDailyBudget } from "../../src/budgets/cluster-tenant-daily.budget.js";
import { ChunkSignOffToolApproval } from "../../src/channels/chunk-sign-off.tool-approval.js";
import { ClusterQueueChunkSignOffChannel } from "../../src/channels/cluster-queue-chunk-sign-off.channel.js";
import { ChunkDraftDto } from "../../src/dto/chunk-draft.dto.js";
import { DecomposeSplitDecisionDto } from "../../src/dto/decompose-split-decision.dto.js";
import { DecomposedLeafDto } from "../../src/dto/decomposed-leaf.dto.js";
import { RequestChunkSignOffTool } from "../../src/tools/request-chunk-sign-off.tool.js";

describe("05-cluster-work-stealing — Agents, Budgets & Sign-Off Channel", () => {
  it("ChunkWorkerAgent processes chunks with RequestChunkSignOffTool and handles tool timeouts", async () => {
    const worker = await testAgent(ChunkWorkerAgent, {
      channels: [AutoApproveChannel.for(ChunkSignOffToolApproval)],
    });
    try {
      const okRun = await worker.run(
        { task: { chunkId: "chunk-1", payload: "High-risk batch segment" } },
        {
          ownerId: "operator-1",
          model: [
            callTool(RequestChunkSignOffTool, {
              chunkId: "chunk-1",
              payload: "High-risk batch segment",
            }),
            replyWith(ChunkDraftDto, {
              chunkId: "chunk-1",
              summary: "Approved high-risk chunk chunk-1: High-risk batch segment",
            }),
          ],
        },
      );
      expect(okRun.answer).toEqual({
        chunkId: "chunk-1",
        summary: "Approved high-risk chunk chunk-1: High-risk batch segment",
      });
      expect(okRun.toolCalls).toHaveLength(1);
    } finally {
      await worker.close();
    }

    const timeoutWorker = await testAgent(ChunkWorkerAgent, {
      channels: [AutoApproveChannel.for(ChunkSignOffToolApproval)],
    });
    try {
      timeoutWorker.mockTool(RequestChunkSignOffTool).thenFail(ToolFailure.Timeout);
      const fallbackRun = await timeoutWorker.run(
        { task: { chunkId: "chunk-2", payload: "Timed-out segment" } },
        {
          ownerId: "operator-1",
          model: [
            callTool(RequestChunkSignOffTool, {
              chunkId: "chunk-2",
              payload: "Timed-out segment",
            }),
            replyWith(ChunkDraftDto, {
              chunkId: "chunk-2",
              summary: "Deferred after sign-off timeout",
            }),
          ],
        },
      );
      expect(fallbackRun.answer).toEqual({
        chunkId: "chunk-2",
        summary: "Deferred after sign-off timeout",
      });
    } finally {
      await timeoutWorker.close();
    }
  });

  it("ShardAnalyzerAgent emits oneOf leaf or split variants and rejects persistently invalid answers", async () => {
    const analyzer = await testAgent(ShardAnalyzerAgent);
    try {
      const splitRun = await analyzer.run(
        { node: { nodeLabel: "root", level: 0 } },
        {
          model: replyWith(DecomposeSplitDecisionDto, {
            reason: "Broad root shard requires left/right decomposition",
          }),
        },
      );
      expect(splitRun.variant).toBe("DecomposeSplitDecisionDto");
      expect(splitRun.answer).toEqual({
        reason: "Broad root shard requires left/right decomposition",
      });

      const leafRun = await analyzer.run(
        { node: { nodeLabel: "root/L", level: 1 } },
        {
          model: replyWith(DecomposedLeafDto, {
            report: "Completed leaf analysis for root/L",
          }),
        },
      );
      expect(leafRun.variant).toBe("DecomposedLeafDto");
      expect(leafRun.answer).toEqual({
        report: "Completed leaf analysis for root/L",
      });

      await expect(
        analyzer.run(
          { node: { nodeLabel: "root/R", level: 1 } },
          {
            model: [
              replyWithInvalidAnswer(DecomposedLeafDto, { report: 42 as unknown as string }),
              replyWithInvalidAnswer(DecomposedLeafDto, { report: 42 as unknown as string }),
              replyWithInvalidAnswer(DecomposedLeafDto, { report: 42 as unknown as string }),
            ],
          },
        ),
      ).rejects.toBeInstanceOf(StepError.AgentAnswerInvalid);
    } finally {
      await analyzer.close();
    }
  });

  it("verifies cluster @Budget limits and ClusterQueueChunkSignOffChannel awaitReply outcome", async () => {
    expect((await testUnit(ClusterAppDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(100),
    );
    expect((await testUnit(ClusterTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(20),
    );
    expect((await testUnit(ClusterExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(2),
    );

    const channel = testUnit(ClusterQueueChunkSignOffChannel);
    const { output } = await channel.run((c) =>
      c.send({
        pauseId: "pause-cluster-1",
        input: { chunkId: "chunk-1", payload: "Segment #1" },
      } as ChannelAsk<ChunkSignOffToolApproval>),
    );
    expect(output).toEqual(ChannelOutcome.awaitReply());
  });
});
