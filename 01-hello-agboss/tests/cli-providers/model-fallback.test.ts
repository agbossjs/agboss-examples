import { Application, Clock, ExecutionStatus, Logger, createApp } from "@agboss/core";
import {
  ModelCost,
  ModelProvider,
  PromptCaching,
  Reasoning,
  RetryPolicy,
  type ModelProviderHandler,
  type ModelProviderRequest,
  type ModelProviderResponse,
} from "@agboss/core/models";
import { ms, seconds, usd } from "@agboss/core/units";
import { afterEach, describe, expect, it } from "vitest";
import { HelloApplicationDailyBudget } from "../../src/budgets/hello-application-daily.budget.js";
import { HelloExecutionBudget } from "../../src/budgets/hello-execution.budget.js";
import { HelloTenantDailyBudget } from "../../src/budgets/hello-tenant-daily.budget.js";
import { claudeCliModelProvider } from "../../src/cli-providers/claude-cli.provider.js";
import { CLI_PROVIDER_POLICY } from "../../src/cli-providers/provider-policy.js";
import { HelloExecutionContext } from "../../src/contexts/hello-execution.context.js";
import { HelloTenantContext } from "../../src/contexts/hello-tenant.context.js";
import { StreamingAnswerWorkflowStart } from "../../src/workflows/streaming-answer/streaming-answer.workflow-start.js";
import { StreamingAnswerWorkflow } from "../../src/workflows/streaming-answer/streaming-answer.workflow.js";
import { fakeCliRuns } from "./harness.js";

const INIT = { type: "system", subtype: "init", tools: ["StructuredOutput"] } as const;
const OK_RESULT = {
  type: "result",
  is_error: false,
  structured_output: { kind: "text", text: "from-claude", calls: null },
  usage: { input_tokens: 10, output_tokens: 2 },
} as const;
const OPTIONS = { ownerId: "user-1", tenant: { tenantId: "tenant-acme", plan: "pro" as const }, execution: { userId: "user-1" } };

const claudeError = (over: Record<string, unknown>): Record<string, unknown> => ({
  type: "result",
  is_error: true,
  result: "There's an issue with the selected model (claude-sonnet-4-5). Please try again.",
  ...over,
});

afterEach(() => {
  delete process.env.AGBOSS_CLAUDE_BINARY;
});

function buildFallbackApplication(onBackup: () => void): new () => object {
  @ModelProvider({
    name: "backup-cli-test-model-provider",
    description: "Backup provider for CLI failover tests",
    timeout: seconds(30),
    maxStreamDuration: seconds(60),
    cost: ModelCost.fromResponse(),
    reasoning: Reasoning.off(),
    promptCaching: PromptCaching.off(),
  })
  class BackupModelProvider implements ModelProviderHandler {
    complete(): Promise<ModelProviderResponse> {
      onBackup();
      return Promise.resolve({
        text: "from-backup",
        usage: { inputTokens: 4, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
        cost: usd(0),
      });
    }
  }

  const BaseClaude = claudeCliModelProvider({ acknowledgeVendorTermsRisk: true });

  @ModelProvider({
    name: "primary-claude-cli-test-model-provider",
    description: "Claude CLI with backup fallback",
    ...CLI_PROVIDER_POLICY,
    retryPolicy: RetryPolicy.exponential({
      maxAttempts: CLI_PROVIDER_POLICY.retryPolicy.maxAttempts,
      retryOn: CLI_PROVIDER_POLICY.retryPolicy.retryOn,
      initialDelay: ms(20),
      maxDelay: ms(50),
      jitter: false,
    }),
    fallback: BackupModelProvider,
    deps: [Logger, Clock],
  })
  class PrimaryClaudeModelProvider implements ModelProviderHandler {
    readonly #inner: InstanceType<typeof BaseClaude>;
    constructor(logger: Logger, clock: Clock) {
      this.#inner = new BaseClaude(logger, clock);
    }
    complete(req: ModelProviderRequest): Promise<ModelProviderResponse> {
      return this.#inner.complete(req);
    }
  }

  @Application({
    name: "cli-fallback-test-application",
    version: "0.1.1",
    tenantContext: HelloTenantContext,
    executionContext: HelloExecutionContext,
    workflows: [StreamingAnswerWorkflow],
    modelProvider: PrimaryClaudeModelProvider,
    providers: [PrimaryClaudeModelProvider, BackupModelProvider],
    budgets: [HelloApplicationDailyBudget, HelloTenantDailyBudget, HelloExecutionBudget],
  })
  class CliFallbackTestApplication {}

  return CliFallbackTestApplication;
}

async function runWithFallback(
  exercise: (ask: () => Promise<{ readonly text: string }>, backupCalls: () => number) => Promise<void>,
): Promise<void> {
  let backups = 0;
  const app = await createApp(buildFallbackApplication(() => { backups += 1; }));
  try {
    await exercise(async () => {
      const result = await app.execute(StreamingAnswerWorkflowStart, { text: "Ping" }, OPTIONS);
      expect(result.status).toBe(ExecutionStatus.Finished);
      return { text: result.output?.text ?? "" };
    }, () => backups);
  } finally {
    await app.close();
  }
}

describe("#1255: retries, circuit breaker and fallback on transient vs retired models", () => {
  it("529 wrapped in 'issue with the selected model' is retried and recovers; exhausted 429 fails over immediately", async () => {
    const recovered = fakeCliRuns([
      { events: [INIT, claudeError({ api_error_status: 529, api_error_type: "overloaded_error" })] },
      { events: [INIT, OK_RESULT] },
    ]);
    process.env.AGBOSS_CLAUDE_BINARY = recovered.binary;
    await runWithFallback(async (ask, backupCalls) => {
      expect(await ask()).toEqual({ text: "from-claude" });
      expect(recovered.calls()).toHaveLength(2);
      expect(backupCalls()).toBe(0);
    });

    const throttled = fakeCliRuns([
      { events: [INIT, claudeError({ api_error_status: 429, api_error_type: "rate_limit_error" })] },
    ]);
    process.env.AGBOSS_CLAUDE_BINARY = throttled.binary;
    await runWithFallback(async (ask, backupCalls) => {
      expect(await ask()).toEqual({ text: "from-backup" });
      expect(throttled.calls()).toHaveLength(2);
      expect(backupCalls()).toBe(1);
    });
  });

  it("a retired model (404 not_found_error) is not retried per call, and trips the fallback once the breaker opens", async () => {
    const retired = fakeCliRuns([
      {
        events: [
          INIT,
          claudeError({
            api_error_status: 404,
            api_error_type: "not_found_error",
            result: "There's an issue with the selected model (claude-retired-snapshot). It may not exist.",
          }),
        ],
      },
    ]);
    process.env.AGBOSS_CLAUDE_BINARY = retired.binary;

    await runWithFallback(async (ask, backupCalls) => {
      const threshold = CLI_PROVIDER_POLICY.circuitBreakerPolicy.failureThreshold;
      for (let i = 1; i <= threshold; i++) {
        await expect(ask()).rejects.toThrow(/does not know the model/u);
        expect(retired.calls()).toHaveLength(i);
        expect(backupCalls()).toBe(0);
      }
      expect(await ask()).toEqual({ text: "from-backup" });
      expect(retired.calls()).toHaveLength(threshold);
      expect(backupCalls()).toBe(1);
    });
  });
});
