import { createHash } from "node:crypto";
import { ExecutionStatus, StepError } from "@agboss/core";
import { ModelProviderMessageRole, PromptCaching, Reasoning } from "@agboss/core/models";
import {
  callTool,
  replyWith,
  testAgent,
  testUnit,
  testWith,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import {
  AskBillingTool,
  BillingTargetConfigService,
  CatalogMcpServer,
  configureTriageMeshTarget,
  SearchCatalogTool,
  TriageAgent,
  TriageAppDailyBudget,
  TriageExecutionBudget,
  TriageResponseDto,
  TriageTenantDailyBudget,
} from "../../apps/1-order-gateway/src/order-gateway.application.js";
import { BillingA2AAgent } from "../../apps/1-order-gateway/src/a2a/billing.a2a-agent.js";
import { TriageWorkflow } from "../../apps/1-order-gateway/src/workflows/triage/triage.workflow.js";
import { InvoiceReviewerAgent } from "../../apps/2-billing-a2a/src/agents/invoice-reviewer/invoice-reviewer.agent.js";
import {
  BillingApiKeyDirectory,
  BillingAppDailyBudget,
  BillingApplication,
  BillingExecutionBudget,
  BillingTenantDailyBudget,
  BillingWorkflow,
  BillingWorkflowFinish,
  BillingWorkflowStart,
  InvoiceReviewWorkflowStart,
} from "../../apps/2-billing-a2a/src/billing.application.js";
import { InvoiceReplyJudge } from "../../apps/2-billing-a2a/src/judges/invoice-reply.judge.js";
import { InvoiceReviewerOfflineModelProvider } from "../../apps/2-billing-a2a/src/model-providers/invoice-reviewer-offline.model-provider.js";
import { InvoiceReviewWorkflowFinish } from "../../apps/2-billing-a2a/src/workflows/invoice-review/invoice-review.workflow-finish.js";
import { InvoiceReviewWorkflow } from "../../apps/2-billing-a2a/src/workflows/invoice-review/invoice-review.workflow.js";
import {
  CatalogAppDailyBudget,
  CatalogApplication,
  CatalogExecutionBudget,
  CatalogInventoryService,
  CatalogTenantDailyBudget,
  CatalogWorkflow,
  CatalogWorkflowFinish,
  CatalogWorkflowStart,
  LookupSkuAgent,
  LookupSkuTool,
  resetCatalogExecutionCount,
  SkuDetailsDto,
} from "../../apps/3-catalog-mcp/src/catalog.application.js";
import { CatalogApiKeyDirectory } from "../../apps/3-catalog-mcp/src/services/catalog-api-key-directory.service.js";

const CSV_BYTES = Buffer.from("sku,qty,unit_usd\nSKU-100,2,50\nSKU-200,1,25\n", "utf8");
const CSV_SHA256 = createHash("sha256").update(CSV_BYTES).digest("hex");

describe("06-enterprise-agent-mesh — Agents, Budgets, Services & Sub-Workflows", () => {
  it("TriageAgent coordinates CatalogMcpServer and BillingA2AAgent and handles tool failures", async () => {
    const agent = await testAgent(TriageAgent, {
      workflow: TriageWorkflow,
      components: [BillingTargetConfigService],
    });
    try {
      agent.mockMcp(CatalogMcpServer).thenReturn({
        "lookup-sku-tool": ({ sku }) =>
          Promise.resolve({
            sku,
            title: `Enterprise Rack Module (${sku})`,
            unitPriceUsd: 1250,
            inStockUnits: 14,
          }),
      });
      agent.mockService(BillingA2AAgent).execute.mockResolvedValue({
        invoiceId: "INV-5001",
        resolution: "Verified $45 SLA credit",
        creditedUsd: 45,
        resolvedTenantId: "acme",
      });

      const okRun = await agent.run(
        {
          request: {
            invoiceId: "INV-5001",
            sku: "SKU-GPU-900",
            question: "Check stock and SLA credit",
          },
        },
        {
          model: [
            callTool(SearchCatalogTool, { sku: "SKU-GPU-900" }),
            callTool(AskBillingTool, { invoiceId: "INV-5001", question: "Verify SLA credit" }),
            replyWith(TriageResponseDto, {
              invoiceId: "INV-5001",
              sku: "SKU-GPU-900",
              summary: "SKU-GPU-900 in stock; INV-5001 credited $45.",
              creditedUsd: 45,
            }),
          ],
        },
      );
      expect(okRun.answer).toEqual({
        invoiceId: "INV-5001",
        sku: "SKU-GPU-900",
        summary: "SKU-GPU-900 in stock; INV-5001 credited $45.",
        creditedUsd: 45,
      });
    } finally {
      await agent.close();
    }

    const timeoutAgent = await testAgent(TriageAgent, {
      workflow: TriageWorkflow,
      components: [BillingTargetConfigService],
    });
    try {
      timeoutAgent.mockTool(SearchCatalogTool).thenFail(ToolFailure.Timeout);
      const degradedRun = await timeoutAgent.run(
        {
          request: {
            invoiceId: "INV-5002",
            sku: "SKU-GPU-901",
            question: "Check stock during catalog outage",
          },
        },
        {
          model: [
            callTool(SearchCatalogTool, { sku: "SKU-GPU-901" }),
            replyWith(TriageResponseDto, {
              invoiceId: "INV-5002",
              sku: "SKU-GPU-901",
              summary: "Catalog timed out; please retry.",
              creditedUsd: 0,
            }),
          ],
        },
      );
      expect(degradedRun.answer).toMatchObject({ creditedUsd: 0 });
    } finally {
      await timeoutAgent.close();
    }
  });

  it("InvoiceReviewerAgent reads CSV attachment and retries when InvoiceReplyJudge rejects incomplete reply", async () => {
    const reviewer = await testAgent(InvoiceReviewerAgent, {
      workflow: InvoiceReviewWorkflow,
    });
    try {
      reviewer
        .mockModel(InvoiceReplyJudge)
        .thenReturn(replyWith("FAIL: missing total"))
        .thenReturn(replyWith("PASS: states item count and total"));

      const run = await reviewer.run(
        {
          request: {
            question: "What is the invoice total?",
            invoice: {
              mediaType: "text/csv",
              filename: "invoice.csv",
              inline: CSV_BYTES.toString("base64"),
              sha256: CSV_SHA256,
              sizeBytes: CSV_BYTES.byteLength,
            },
          },
        },
        {
          model: [
            replyWith("Looks fine."),
            replyWith("INV-100 has 2 line items totalling 125.00 USD."),
          ],
        },
      );
      expect(run.output).toBe("INV-100 has 2 line items totalling 125.00 USD.");
      expect(run.judgeVerdicts.map((v) => v.passed)).toEqual([false, true]);
    } finally {
      await reviewer.close();
    }
  });

  it("LookupSkuAgent calls LookupSkuTool and rejects exhausted invalid output", async () => {
    resetCatalogExecutionCount();
    const skuAgent = await testAgent(LookupSkuAgent, {
      workflow: CatalogWorkflow,
      components: [CatalogInventoryService],
    });
    try {
      const okRun = await skuAgent.run(
        { request: { sku: "SKU-777" } },
        {
          model: [
            callTool(LookupSkuTool, { sku: "SKU-777" }),
            replyWith(SkuDetailsDto, {
              sku: "SKU-777",
              title: "Enterprise Rack Module (SKU-777)",
              unitPriceUsd: 1250,
              inStockUnits: 14,
            }),
          ],
        },
      );
      expect(okRun.answer).toMatchObject({ sku: "SKU-777", unitPriceUsd: 1250 });

      await expect(
        skuAgent.run(
          { request: { sku: "SKU-BAD" } },
          {
            model: [
              replyWith("not json" as unknown as never),
              replyWith("not json" as unknown as never),
              replyWith("not json" as unknown as never),
            ],
          },
        ),
      ).rejects.toBeInstanceOf(StepError.AgentAnswerInvalid);
    } finally {
      await skuAgent.close();
    }
  });

  it("verifies Budgets, API Key Directories, TargetConfig, and InvoiceReviewerOfflineModelProvider", async () => {
    expect((await testUnit(TriageAppDailyBudget).run((b) => b.maxSpend())).output).toEqual(usd(50));
    expect((await testUnit(TriageTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(10),
    );
    expect((await testUnit(TriageExecutionBudget).run((b) => b.maxSpend())).output).toEqual(usd(1));

    expect((await testUnit(BillingAppDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(30),
    );
    expect((await testUnit(BillingTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(5),
    );
    expect((await testUnit(BillingExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.5),
    );

    expect((await testUnit(CatalogAppDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(20),
    );
    expect((await testUnit(CatalogTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(5),
    );
    expect((await testUnit(CatalogExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.5),
    );

    configureTriageMeshTarget({
      billingUrl: "http://127.0.0.1:9999/a2a",
      apiKey: "key-custom",
      extraHeaders: { "x-trace": "1" },
    });
    const targetCfg = new BillingTargetConfigService();
    expect(targetCfg.baseUrl()).toBe("http://127.0.0.1:9999/a2a");
    expect(targetCfg.apiKey()).toBe("key-custom");
    expect(targetCfg.extraHeaders()).toEqual({ "x-trace": "1" });
    configureTriageMeshTarget({
      billingUrl: "http://127.0.0.1:8081/a2a",
      apiKey: "key-acme",
      extraHeaders: {},
    });

    const inv = new CatalogInventoryService();
    expect(await inv.lookup("SKU-101")).toMatchObject({ sku: "SKU-101", inStockUnits: 14 });

    const offlineProvider = testUnit(InvoiceReviewerOfflineModelProvider);
    const completed = await offlineProvider.run((p) =>
      p.complete({
        model: "openai/gpt-4o-mini",
        temperature: 0,
        maxTokens: 300,
        reasoning: Reasoning.off(),
        promptCaching: PromptCaching.off(),
        signal: AbortSignal.timeout(5000),
        messages: [
          {
            role: ModelProviderMessageRole.User,
            text: "INV-300\nsku,qty,unit_usd\nSKU-1,2,50\n",
          },
        ],
        tools: [],
      }),
    );
    expect(completed.output.text).toContain("INV-300 has 1 line items totalling 100.00 USD");
  });
});

const billingWorkflowTest = testWith(BillingApplication);
const catalogWorkflowTest = testWith(CatalogApplication);

billingWorkflowTest(
  "BillingWorkflow and InvoiceReviewWorkflow execute end-to-end with API key directory",
  async ({ app, mockModel }) => {
    expect(BillingWorkflow).toBeDefined();
    expect(InvoiceReviewWorkflow).toBeDefined();
    await app.ready();

    const dir = app.get(BillingApiKeyDirectory);
    expect((await dir.grantOf("key-acme"))?.canAnswerPauses).toBe(true);
    expect((await dir.grantOf("key-readonly"))?.canAnswerPauses).toBe(false);
    expect(await dir.grantOf("unknown")).toBeUndefined();

    const billingRes = await app.execute(
      BillingWorkflowStart,
      { invoiceId: "INV-900", question: "Check SLA" },
      { tenant: { tenantId: "acme" } },
    );
    expect(billingRes).toFinishWith(BillingWorkflowFinish, {
      invoiceId: "INV-900",
      resolution: "Invoice INV-900 verified for tenant acme; $45.00 SLA credit applied.",
      creditedUsd: 45,
      resolvedTenantId: "acme",
    });

    mockModel(InvoiceReviewerAgent).thenReturn(
      replyWith("INV-900 has 2 line items totalling 125.00 USD."),
    );
    mockModel(InvoiceReplyJudge).thenReturn(replyWith("PASS"));

    const reviewRes = await app.execute(InvoiceReviewWorkflowStart, {
      question: "Total?",
      invoice: {
        mediaType: "text/csv",
        filename: "inv.csv",
        inline: CSV_BYTES.toString("base64"),
        sha256: CSV_SHA256,
        sizeBytes: CSV_BYTES.byteLength,
      },
    });
    expect(reviewRes).toFinishWith(InvoiceReviewWorkflowFinish, {
      text: "INV-900 has 2 line items totalling 125.00 USD.",
    });
  },
);

catalogWorkflowTest(
  "CatalogWorkflow executes end-to-end with CatalogApiKeyDirectory",
  async ({ app, mockModel }) => {
    expect(CatalogWorkflow).toBeDefined();
    await app.ready();

    const dir = app.get(CatalogApiKeyDirectory);
    expect(await dir.grantOf("key-catalog-reader")).toEqual({
      clientId: "catalog-reader",
      tenantId: "acme",
    });
    expect(await dir.grantOf("unknown")).toBeUndefined();

    mockModel(LookupSkuAgent).thenReturn(
      callTool(LookupSkuTool, { sku: "SKU-888" }),
      replyWith(SkuDetailsDto, {
        sku: "SKU-888",
        title: "Enterprise Rack Module (SKU-888)",
        unitPriceUsd: 1250,
        inStockUnits: 14,
      }),
    );

    const res = await app.execute(CatalogWorkflowStart, { sku: "SKU-888" });
    expect(res.status).toBe(ExecutionStatus.Finished);
    expect(res).toFinishWith(CatalogWorkflowFinish, {
      sku: "SKU-888",
      title: "Enterprise Rack Module (SKU-888)",
      unitPriceUsd: 1250,
      inStockUnits: 14,
    });
  },
);
