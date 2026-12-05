import { StepError } from "@agboss/core";
import { replyWith, replyWithInvalidAnswer, testAgent, testUnit } from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { CreditAnalystAgent } from "../../src/agents/credit-analyst/credit-analyst.agent.js";
import { MemoEditorAgent } from "../../src/agents/memo-editor/memo-editor.agent.js";
import { RiskOfficerAgent } from "../../src/agents/risk-officer/risk-officer.agent.js";
import { CreditReviewApplicationDailyBudget } from "../../src/budgets/application-daily.budget.js";
import { CreditReviewExecutionBudget } from "../../src/budgets/execution.budget.js";
import { CreditReviewTenantDailyBudget } from "../../src/budgets/tenant-daily.budget.js";
import { CreditMemoDto } from "../../src/dto/credit-memo.dto.js";
import { MemoApprovedDto } from "../../src/dto/memo-approved.dto.js";
import { MemoChangesRequestedDto } from "../../src/dto/memo-changes-requested.dto.js";
import { SOUND_APPLICATION } from "../support/applications.js";

describe("09-review-loop-and-routing — Agents and Budgets unit tests", () => {
  it("CreditAnalystAgent writes a CreditMemoDto and fails with StepError.AgentAnswerInvalid after exhausted invalid replies", async () => {
    const analyst = await testAgent(CreditAnalystAgent);
    try {
      const ok = await analyst.run(
        { application: SOUND_APPLICATION },
        {
          model: replyWith(CreditMemoDto, {
            text: "Dana Levi meets all retail thresholds; DTI 0.28.",
            recommendedLimitUsd: 40_000,
          }),
        },
      );
      expect(ok.answer).toEqual({
        text: "Dana Levi meets all retail thresholds; DTI 0.28.",
        recommendedLimitUsd: 40_000,
      });

      await expect(
        analyst.run(
          { application: SOUND_APPLICATION },
          {
            model: [
              replyWithInvalidAnswer(CreditMemoDto, { text: "" }),
              replyWithInvalidAnswer(CreditMemoDto, { text: "" }),
              replyWithInvalidAnswer(CreditMemoDto, { text: "" }),
            ],
          },
        ),
      ).rejects.toThrow(StepError.AgentAnswerInvalid);
    } finally {
      await analyst.close();
    }
  });

  it("RiskOfficerAgent emits MemoChangesRequestedDto or MemoApprovedDto and rejects invalid answers", async () => {
    const officer = await testAgent(RiskOfficerAgent);
    try {
      const changes = await officer.run(
        {
          application: SOUND_APPLICATION,
          memo: { text: "v1 memo", recommendedLimitUsd: 40_000 },
        },
        {
          model: replyWith(MemoChangesRequestedDto, {
            notes: "State collateral coverage explicitly.",
          }),
        },
      );
      expect(changes.answer).toEqual({ notes: "State collateral coverage explicitly." });

      const approved = await officer.run(
        {
          application: SOUND_APPLICATION,
          memo: { text: "v2 memo with flat equity", recommendedLimitUsd: 40_000 },
        },
        {
          model: replyWith(MemoApprovedDto, { note: "Thresholds and equity documented." }),
        },
      );
      expect(approved.answer).toEqual({ note: "Thresholds and equity documented." });

      await expect(
        officer.run(
          {
            application: SOUND_APPLICATION,
            memo: { text: "v2 memo", recommendedLimitUsd: 40_000 },
          },
          {
            model: [
              replyWithInvalidAnswer(MemoChangesRequestedDto, { notes: 123 }),
              replyWithInvalidAnswer(MemoChangesRequestedDto, { notes: 123 }),
              replyWithInvalidAnswer(MemoChangesRequestedDto, { notes: 123 }),
            ],
          },
        ),
      ).rejects.toThrow(StepError.AgentAnswerInvalid);
    } finally {
      await officer.close();
    }
  });

  it("MemoEditorAgent rewrites over bounded historyOf(CreditMemoDto) and rejects invalid answers", async () => {
    const editor = await testAgent(MemoEditorAgent);
    try {
      const rewritten = await editor.run(
        {
          application: SOUND_APPLICATION,
          memo: {
            current: { text: "v2 memo", recommendedLimitUsd: 40_000 },
            previous: [{ text: "v1 memo", recommendedLimitUsd: 40_000 }],
          },
          changes: { notes: "Cap recommended limit at 35,000 USD." },
        },
        {
          model: replyWith(CreditMemoDto, {
            text: "v3 memo capped at 35,000 USD.",
            recommendedLimitUsd: 35_000,
          }),
        },
      );
      expect(rewritten.answer).toEqual({
        text: "v3 memo capped at 35,000 USD.",
        recommendedLimitUsd: 35_000,
      });

      await expect(
        editor.run(
          {
            application: SOUND_APPLICATION,
            memo: {
              current: { text: "v2 memo", recommendedLimitUsd: 40_000 },
              previous: [],
            },
            changes: { notes: "Fix numbers." },
          },
          {
            model: [
              replyWithInvalidAnswer(CreditMemoDto, { recommendedLimitUsd: "bad" }),
              replyWithInvalidAnswer(CreditMemoDto, { recommendedLimitUsd: "bad" }),
              replyWithInvalidAnswer(CreditMemoDto, { recommendedLimitUsd: "bad" }),
            ],
          },
        ),
      ).rejects.toThrow(StepError.AgentAnswerInvalid);
    } finally {
      await editor.close();
    }
  });

  it("CreditReviewApplicationDailyBudget, CreditReviewTenantDailyBudget, and CreditReviewExecutionBudget enforce caps", async () => {
    const appCap = await testUnit(CreditReviewApplicationDailyBudget).run((b) => b.maxSpend());
    const tenantCap = await testUnit(CreditReviewTenantDailyBudget).run((b) => b.maxSpend());
    const execCap = await testUnit(CreditReviewExecutionBudget).run((b) => b.maxSpend());

    expect(appCap.output).toEqual(usd(2));
    expect(tenantCap.output).toEqual(usd(1));
    expect(execCap.output).toEqual(usd(0.05));
    expect(execCap.output).toBeLessThan(tenantCap.output);
  });
});
