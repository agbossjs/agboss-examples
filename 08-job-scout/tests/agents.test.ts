import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureEnv, provide, ToolCallStatus } from "@agboss/core";
import {
  AutoApproveChannel,
  callTool,
  replyWith,
  testAgent,
  testUnit,
  ToolFailure,
} from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { ProfilerAgent } from "../src/agents/profiler.agent.js";
import { ScoutAgent } from "../src/agents/scout.agent.js";
import { ShortlistAgent } from "../src/agents/shortlist.agent.js";
import { SaveShortlistToolApproval } from "../src/approvals/save-shortlist.tool-approval.js";
import {
  ApplicationDailyBudget,
  ExecutionBudget,
  TenantDailyBudget,
} from "../src/config/budgets.js";
import { NOTES_DIR } from "../src/config/paths.js";
import { DEFAULTS } from "../src/config/settings.js";
import { jobScoutEnv } from "../src/job-scout.env.js";
import { JobScout } from "../src/job-scout.workflow.js";
import { SaveShortlist } from "../src/mcp/save-shortlist.mcp.js";
import { ShortlistServer } from "../src/mcp/shortlist.server.js";
import { DecisionsModelProvider } from "../src/model-providers/openrouter.model-provider.js";
import { CompanyNotes, NOTES_INDEX } from "../src/rag/company-notes.rag.js";
import { GreenhouseJobs } from "../src/tools/greenhouse-jobs.tool.js";
import { ReadResume } from "../src/tools/read-resume.tool.js";
import { SearchCompanyNotes } from "../src/tools/search-company-notes.tool.js";

const agentOptions = {
  workflow: JobScout,
  defaults: DEFAULTS,
  components: [DecisionsModelProvider],
  env: configureEnv(jobScoutEnv, { greenhouseApiUrl: "https://greenhouse.test" }),
};

describe("job-scout agents, budgets and knowledge base unit tests", () => {
  it("ProfilerAgent reads a resume and handles ReadResume failures", async () => {
    const profiler = await testAgent(ProfilerAgent, agentOptions);
    try {
      profiler.mockTool(ReadResume).thenReturn({
        path: "/tmp/cv.md",
        format: "markdown",
        text: "Senior Backend Engineer, TypeScript",
        truncated: false,
      });
      const ok = await profiler.run("Read /tmp/cv.md", {
        model: [
          callTool(ReadResume, { path: "/tmp/cv.md" }),
          replyWith("Brief: Senior Backend Engineer in Israel."),
        ],
      });
      expect(ok.output).toBe("Brief: Senior Backend Engineer in Israel.");
      expect(ok.toolCalls[0]?.status).toBe(ToolCallStatus.Succeeded);
    } finally {
      await profiler.close();
    }

    const failingProfiler = await testAgent(ProfilerAgent, agentOptions);
    try {
      failingProfiler.mockTool(ReadResume).thenFail(ToolFailure.Timeout);
      const degraded = await failingProfiler.run("Read /tmp/missing.md", {
        model: [
          callTool(ReadResume, { path: "/tmp/missing.md" }),
          replyWith("Could not read that resume; please check the path."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toContain("Could not read");
    } finally {
      await failingProfiler.close();
    }
  });

  it("ScoutAgent searches Greenhouse and company notes and recovers from tool failures", async () => {
    const scout = await testAgent(ScoutAgent, agentOptions);
    try {
      scout.mockTool(GreenhouseJobs).thenReturn({
        searched: ["fireblocks"],
        failedBoards: [],
        afterFilters: 1,
        judged: 1,
        judgeFailures: 0,
        passed: 1,
        jobs: [
          {
            company: "Fireblocks",
            title: "Senior Backend Engineer",
            location: "Tel Aviv",
            department: "R&D",
            url: "https://example.com/1",
            updated: "2026-09-20",
            fit: 92,
            matchedSkills: ["TypeScript"],
          },
        ],
      });
      scout.mockTool(SearchCompanyNotes).thenReturn({
        results: [{ text: "Fireblocks builds MPC custody infra.", source: "fireblocks.md" }],
      });

      const ok = await scout.run("Search backend roles", {
        model: [
          callTool(GreenhouseJobs, {
            profile: "Senior Backend Engineer",
            locations: ["Israel"],
            titleMustInclude: [],
            excludeTitleWords: [],
            skills: ["TypeScript"],
            boards: ["fireblocks"],
            count: 5,
            minFit: 0.5,
          }),
          callTool(SearchCompanyNotes, { query: "Fireblocks" }),
          replyWith("1. Senior Backend Engineer at Fireblocks (92% fit)."),
        ],
      });
      expect(ok.toolCalls).toHaveLength(2);
      expect(ok.output).toContain("Fireblocks");
    } finally {
      await scout.close();
    }

    const failingScout = await testAgent(ScoutAgent, agentOptions);
    try {
      failingScout.mockTool(GreenhouseJobs).thenFail(ToolFailure.Timeout);
      const degraded = await failingScout.run("Search backend roles", {
        model: [
          callTool(GreenhouseJobs, {
            profile: "Senior Backend Engineer",
            locations: ["Israel"],
            titleMustInclude: [],
            excludeTitleWords: [],
            skills: [],
            boards: ["fireblocks"],
            count: 5,
            minFit: 0.5,
          }),
          replyWith("Greenhouse boards are temporarily unavailable."),
        ],
      });
      expect(degraded.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(degraded.output).toContain("unavailable");
    } finally {
      await failingScout.close();
    }
  });

  it("ShortlistAgent saves approved jobs and skips rejected saves", async () => {
    const jobItem = {
      title: "Senior Backend Engineer",
      company: "Fireblocks",
      location: "Tel Aviv",
      link: "https://example.com/1",
      fit: 92,
    };

    const approvedAgent = await testAgent(ShortlistAgent, {
      ...agentOptions,
      channels: [AutoApproveChannel.for(SaveShortlistToolApproval)],
    });
    try {
      const written: string[] = [];
      approvedAgent.mockMcp(ShortlistServer).thenReturn({
        list_directory: () => Promise.resolve({ content: "" }),
        write_file: ({ content }) => {
          written.push(content);
          return Promise.resolve({ content: "ok" });
        },
      });
      const saved = await approvedAgent.run("Save job 1", {
        model: [
          callTool(SaveShortlist, { jobs: [jobItem] }),
          replyWith("Saved 1 job to your shortlist."),
        ],
      });
      expect(saved.output).toContain("Saved 1 job");
      expect(written).toHaveLength(1);
    } finally {
      await approvedAgent.close();
    }

    const failingShortlist = await testAgent(ShortlistAgent, agentOptions);
    try {
      failingShortlist.mockTool(SaveShortlist).thenFail(ToolFailure.Timeout);
      const declined = await failingShortlist.run("Save job 1", {
        model: [
          callTool(SaveShortlist, { jobs: [jobItem] }),
          replyWith("Could not save right now; shortlist left unchanged."),
        ],
      });
      expect(declined.toolCalls[0]?.status).toBe(ToolCallStatus.TimedOut);
      expect(declined.output).toContain("unchanged");
    } finally {
      await failingShortlist.close();
    }
  });

  it("CompanyNotes retrieves matching company notes and empty array on unmatched terms", async () => {
    const folder = mkdtempSync(join(tmpdir(), "notes-unit-"));
    try {
      const runRag = testUnit(CompanyNotes, {
        services: [
          provide(NOTES_INDEX, {
            directory: NOTES_DIR,
            path: join(folder, "notes.sqlite"),
          }),
        ],
      });
      const hit = await runRag("Fireblocks backend", { topK: 2 });
      expect(hit.output[0]?.source).toBe("fireblocks.md");

      const miss = await runRag("zzzzzznonexistentcompanyterm", { topK: 2 });
      expect(miss.output).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("ApplicationDailyBudget, TenantDailyBudget, and ExecutionBudget enforce configured USD caps", async () => {
    const appCap = await testUnit(ApplicationDailyBudget).run((budget) => budget.maxSpend());
    const tenantCap = await testUnit(TenantDailyBudget).run((budget) => budget.maxSpend());
    const execCap = await testUnit(ExecutionBudget).run((budget) => budget.maxSpend());

    expect(appCap.output).toEqual(usd(1));
    expect(tenantCap.output).toEqual(usd(1));
    expect(execCap.output).toEqual(usd(0.1));
    expect(execCap.output).toBeLessThan(appCap.output);
  });
});
