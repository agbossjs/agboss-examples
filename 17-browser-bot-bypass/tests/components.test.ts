import { ToolCallStatus } from "@agboss/core";
import {
  callTool,
  replyWith,
  testAgent,
  testUnit,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { McpStealthWebAgent } from "../src/agents/mcp-stealth-web.agent.js";
import { StealthWebAgent } from "../src/agents/stealth-web.agent.js";
import { BrowserFactory } from "../src/browser/browser-factory.js";
import { ChromeBrowserFactory } from "../src/browser/chrome-browser.factory.js";
import { BrowserApplicationDailyBudget } from "../src/budgets/application-daily.budget.js";
import { BrowserExecutionBudget } from "../src/budgets/execution.budget.js";
import { BrowserTenantDailyBudget } from "../src/budgets/tenant-daily.budget.js";
import { FAKE_WEB, FakeBrowserFactory } from "../src/fake/fake-browser.factory.js";
import { OpenPageStealthViaMcp } from "../src/mcp/open-page-stealth.mcp.js";
import { StealthBrowserServer } from "../src/mcp/stealth-browser.server.js";
import { OpenPageStealth } from "../src/tools/open-page-stealth.tool.js";

const PRICING = "https://docs.example.com/pricing";

describe("17-browser-bot-bypass — Agents, Factory & Budgets", () => {
  it("StealthWebAgent reads allowed pages via OpenPageStealth and handles tool timeouts", async () => {
    const agent = await testAgent(StealthWebAgent, {
      components: [FakeBrowserFactory],
    });
    try {
      const ok = await agent.run("What does Starter cost?", {
        model: [
          callTool(OpenPageStealth, { url: PRICING }),
          replyWith("Starter costs 12 USD per agent per month."),
        ],
      });
      expect(ok.output).toContain("12 USD");
      expect(ok.toolCalls[0]?.status).toBe(ToolCallStatus.Succeeded);
      expect(ok.toolCalls[0]?.output).toEqual(FAKE_WEB[PRICING]);
    } finally {
      await agent.close();
    }

    const timeoutAgent = await testAgent(StealthWebAgent, {
      components: [FakeBrowserFactory],
    });
    try {
      timeoutAgent.mockTool(OpenPageStealth).thenFail(ToolFailure.Timeout);
      const degraded = await timeoutAgent.run("What does Starter cost?", {
        model: [
          callTool(OpenPageStealth, { url: PRICING }),
          replyWith("The page timed out."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toBe("The page timed out.");
    } finally {
      await timeoutAgent.close();
    }
  });

  it("McpStealthWebAgent reads pages via MCP tool and handles tool timeouts without launching Chrome", async () => {
    const agent = await testAgent(McpStealthWebAgent, {
      components: [FakeBrowserFactory],
    });
    try {
      agent.mockMcp(StealthBrowserServer);
      agent.mockTool(OpenPageStealthViaMcp).thenReturn(
        FAKE_WEB[PRICING] ?? { title: "Pricing", text: "Starter 12 USD" },
      );
      const ok = await agent.run("What does Starter cost?", {
        model: [
          callTool(OpenPageStealthViaMcp, { url: PRICING }),
          replyWith("Starter is 12 USD."),
        ],
      });
      expect(ok.output).toBe("Starter is 12 USD.");
      expect(ok.toolCalls[0]?.status).toBe(ToolCallStatus.Succeeded);
    } finally {
      await agent.close();
    }

    const timeoutAgent = await testAgent(McpStealthWebAgent, {
      components: [FakeBrowserFactory],
    });
    try {
      timeoutAgent.mockMcp(StealthBrowserServer);
      timeoutAgent.mockTool(OpenPageStealthViaMcp).thenFail(ToolFailure.Timeout);
      const degraded = await timeoutAgent.run("What does Starter cost?", {
        model: [
          callTool(OpenPageStealthViaMcp, { url: PRICING }),
          replyWith("MCP request timed out."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toBe("MCP request timed out.");
    } finally {
      await timeoutAgent.close();
    }
  });

  it("ChromeBrowserFactory implements BrowserFactory", () => {
    const factory = new ChromeBrowserFactory();
    expect(factory).toBeInstanceOf(BrowserFactory);
    expect(typeof factory.launch).toBe("function");
  });

  it("Budgets enforce daily and execution spend ceilings", async () => {
    expect(
      (await testUnit(BrowserApplicationDailyBudget).run((b) => b.maxSpend())).output,
    ).toEqual(usd(1));
    expect((await testUnit(BrowserTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.5),
    );
    expect((await testUnit(BrowserExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.01),
    );
  });
});
