import { configureEnv, IdempotencyError, Injectable, ToolCallStatus } from "@agboss/core";
import {
  callTool,
  replyWith,
  testAgent,
  testService,
  testUnit,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { SubmitContactAction } from "../src/actions/submit-contact.action.js";
import { McpWebAgent } from "../src/agents/mcp-web.agent.js";
import { WebAgent } from "../src/agents/web.agent.js";
import { BrowserPlaywrightApplication, CardPiiPolicy } from "../src/browser-playwright.application.js";
import { SharedBrowser } from "../src/browser/shared-browser.service.js";
import { BrowserApplicationDailyBudget } from "../src/budgets/application-daily.budget.js";
import { BrowserExecutionBudget } from "../src/budgets/execution.budget.js";
import { BrowserTenantDailyBudget } from "../src/budgets/tenant-daily.budget.js";
import type { ContactReceiptDto, ContactRequestDto } from "../src/dto/contact.dto.js";
import { OpenPageViaMcp } from "../src/mcp/open-page.mcp.js";
import { PlaywrightServer } from "../src/mcp/playwright.server.js";
import { SubmitContactViaMcp } from "../src/mcp/submit-contact.mcp.js";
import { ContactDesk, ticketIdOf } from "../src/services/contact-desk.service.js";
import { siteEnv } from "../src/site/site.env.js";
import { BrowserPlaywrightDatabaseStorage } from "../src/storages/browser-playwright.database-storage.js";
import { OpenPage } from "../src/tools/open-page.tool.js";
import { SubmitContact } from "../src/tools/submit-contact.tool.js";
import { WebWorkflow } from "../src/workflows/web/web.workflow.js";

const REQUEST: ContactRequestDto = {
  reference: "unit-ref-1",
  name: "Ada",
  email: "ada@example.com",
  message: "Please help with billing.",
};

let failSubmit = false;

@Injectable({
  effect: "writes-idempotent",
  reason: "unit test double",
})
class FakeContactDesk extends ContactDesk {
  constructor() {
    super(undefined as never, undefined as never, undefined as never);
  }

  override submit(request: ContactRequestDto): Promise<ContactReceiptDto> {
    if (failSubmit) return Promise.reject(new Error(`desk unavailable for ${request.reference}`));
    return Promise.resolve({ ticketId: "T-42" });
  }
}

describe("16-browser-playwright — Agents, Action, ContactDesk & Budgets", () => {
  it("SubmitContactAction delegates to ContactDesk and propagates errors", async () => {
    failSubmit = false;
    const runner = testUnit(SubmitContactAction, { services: [FakeContactDesk] });
    const ok = await runner({ request: REQUEST });
    expect(ok.output).toEqual({ ticketId: "T-42" });

    failSubmit = true;
    try {
      await expect(runner({ request: REQUEST })).rejects.toThrow("desk unavailable for unit-ref-1");
    } finally {
      failSubmit = false;
    }
  });

  it("WebAgent opens pages, files tickets, and handles tool timeouts", async () => {
    const agent = await testAgent(WebAgent, {
      workflow: WebWorkflow,
      storage: BrowserPlaywrightDatabaseStorage,
      piiPolicies: [CardPiiPolicy],
      components: [SharedBrowser, ContactDesk],
    });
    try {
      agent.mockTool(OpenPage).thenReturn({ title: "Acme Desk", text: "Team plan is $49/mo." });
      agent.mockTool(SubmitContact).thenReturn({ ticketId: "T-7" });
      const ok = await agent.run("Read pricing and file a ticket", {
        model: [
          callTool(OpenPage, { url: "http://shop.test/pricing" }),
          callTool(SubmitContact, REQUEST),
          replyWith("Team plan is $49/mo and ticket T-7 is filed."),
        ],
      });
      expect(ok.output).toContain("T-7");
      expect(ok.toolCalls.map((call) => call.status)).toEqual([
        ToolCallStatus.Succeeded,
        ToolCallStatus.Succeeded,
      ]);
    } finally {
      await agent.close();
    }

    const timeoutAgent = await testAgent(WebAgent, {
      workflow: WebWorkflow,
      storage: BrowserPlaywrightDatabaseStorage,
      piiPolicies: [CardPiiPolicy],
      components: [SharedBrowser, ContactDesk],
    });
    try {
      timeoutAgent.mockTool(OpenPage).thenFail(ToolFailure.Timeout);
      const degraded = await timeoutAgent.run("Read pricing", {
        model: [
          callTool(OpenPage, { url: "http://shop.test/pricing" }),
          replyWith("The page timed out."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toBe("The page timed out.");
    } finally {
      await timeoutAgent.close();
    }
  });

  it("McpWebAgent uses MCP browser tools and handles tool timeouts without launching Chrome", async () => {
    const agent = await testAgent(McpWebAgent, {
      storage: BrowserPlaywrightDatabaseStorage,
    });
    try {
      agent.mockMcp(PlaywrightServer);
      agent.mockTool(OpenPageViaMcp).thenReturn({ title: "Acme Desk", text: "Support hours 9-5." });
      agent.mockTool(SubmitContactViaMcp).thenReturn({ ticketId: "T-9" });
      const ok = await agent.run("Read support page and submit ticket", {
        model: [
          callTool(OpenPageViaMcp, { url: "http://shop.test/" }),
          callTool(SubmitContactViaMcp, REQUEST),
          replyWith("Submitted ticket T-9."),
        ],
      });
      expect(ok.output).toContain("T-9");
      expect(ok.toolCalls.map((call) => call.status)).toEqual([
        ToolCallStatus.Succeeded,
        ToolCallStatus.Succeeded,
      ]);
    } finally {
      await agent.close();
    }

    const failingAgent = await testAgent(McpWebAgent, {
      storage: BrowserPlaywrightDatabaseStorage,
    });
    try {
      failingAgent.mockMcp(PlaywrightServer);
      failingAgent.mockTool(OpenPageViaMcp).thenFail(ToolFailure.Timeout);
      const degraded = await failingAgent.run("Read support page", {
        model: [
          callTool(OpenPageViaMcp, { url: "http://shop.test/" }),
          replyWith("MCP page load timed out."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toBe("MCP page load timed out.");
    } finally {
      await failingAgent.close();
    }
  });

  it("ContactDesk deduplicates identical references and rejects conflicting payloads", async () => {
    const desk = testService(ContactDesk, {
      env: configureEnv(siteEnv, {
        allowedOrigins: "http://shop.test:8080=127.0.0.1",
        contactFormUrl: "http://shop.test:8080/contact",
        contactLookupUrl: "http://127.0.0.1:8080",
      }),
    });
    let sends = 0;
    const send = (): Promise<ContactReceiptDto> => {
      sends += 1;
      return Promise.resolve({ ticketId: "T-101" });
    };

    const first = await desk.run((svc) => svc.once(REQUEST, send));
    const replay = await desk.run((svc) => svc.once(REQUEST, send));
    expect(first.output).toEqual({ ticketId: "T-101" });
    expect(replay.output).toEqual({ ticketId: "T-101" });
    expect(sends).toBe(1);
    expect(ticketIdOf("Ticket T-101 recorded.")).toBe("T-101");
    expect(() => ticketIdOf("No ticket here")).toThrow("names no ticket");

    await expect(
      desk.run((svc) =>
        svc.once(
          {
            reference: REQUEST.reference,
            name: REQUEST.name,
            email: REQUEST.email,
            message: "Different payload",
          },
          send,
        ),
      ),
    ).rejects.toBeInstanceOf(IdempotencyError.KeyConflict);
  });

  it("Budgets enforce daily and execution spend ceilings", async () => {
    expect(BrowserPlaywrightApplication).toBeDefined();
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
