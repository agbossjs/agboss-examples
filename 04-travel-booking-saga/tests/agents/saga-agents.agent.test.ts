import { StepError } from "@agboss/core";
import {
  AutoApproveChannel,
  callTool,
  replyWith,
  replyWithInvalidAnswer,
  testAgent,
  ToolFailure,
} from "@agboss/core/testing";
import { describe, expect, it } from "vitest";
import { ComplianceReviewerAgent } from "../../src/agents/compliance-reviewer/compliance-reviewer.agent.js";
import { FinanceReviewerAgent } from "../../src/agents/finance-reviewer/finance-reviewer.agent.js";
import { ItineraryBriefAgent } from "../../src/agents/itinerary-brief/itinerary-brief.agent.js";
import { ManagerApprovalCoordinatorAgent } from "../../src/agents/manager-approval-coordinator/manager-approval-coordinator.agent.js";
import { RiskReviewerAgent } from "../../src/agents/risk-reviewer/risk-reviewer.agent.js";
import { BookingApprovalToolApproval } from "../../src/channels/booking-approval.tool-approval.js";
import { HighValueHoldOutputDto } from "../../src/dto/high-value-hold-output.dto.js";
import { ItineraryBriefDto } from "../../src/dto/itinerary-brief.dto.js";
import { ReviewerVoteDto } from "../../src/dto/reviewer-vote.dto.js";
import { RequestManagerApprovalTool } from "../../src/tools/request-manager-approval.tool.js";

const SAMPLE_INPUT = {
  request: {
    bookingId: "AGENT-BK-01",
    travelerId: "trav-01",
    flightCode: "SFO-JFK-100",
    hotelCode: "NYC-PLAZA-1",
    totalAmountUsd: 1_800,
    simulatePaymentDecline: false,
  },
  flight: {
    bookingId: "AGENT-BK-01",
    flightReservationId: "FLIGHT-AGENT-BK-01",
    seatHoldCode: "SEAT-SFO-JFK-100-AGENT-BK-01",
  },
  hotel: {
    bookingId: "AGENT-BK-01",
    hotelReservationId: "HOTEL-AGENT-BK-01",
    roomHoldCode: "ROOM-NYC-PLAZA-1-AGENT-BK-01",
  },
} as const;

describe("04-travel-booking-saga — Agent Unit Tests (testAgent)", () => {
  it("FinanceReviewerAgent and ComplianceReviewerAgent validate ReviewerVoteDto and self-repair invalid scores", async () => {
    const finance = await testAgent(FinanceReviewerAgent);
    try {
      const finRun = await finance.run(SAMPLE_INPUT, {
        model: [
          replyWithInvalidAnswer(ReviewerVoteDto, {
            department: "finance",
            approved: true,
            confidenceScore: 150,
            rationale: "Out of range score",
          }),
          replyWith(ReviewerVoteDto, {
            department: "finance",
            approved: true,
            confidenceScore: 95,
            rationale: "Within Q4 budget",
          }),
        ],
      });
      expect(finRun.answer).toEqual({
        department: "finance",
        approved: true,
        confidenceScore: 95,
        rationale: "Within Q4 budget",
      });
    } finally {
      await finance.close();
    }

    const compliance = await testAgent(ComplianceReviewerAgent);
    try {
      const compRun = await compliance.run(SAMPLE_INPUT, {
        model: replyWith(ReviewerVoteDto, {
          department: "compliance",
          approved: true,
          confidenceScore: 88,
          rationale: "Preferred carrier and hotel tier",
        }),
      });
      expect(compRun.answer).toMatchObject({ department: "compliance", approved: true });
    } finally {
      await compliance.close();
    }
  });

  it("RiskReviewerAgent and ManagerApprovalCoordinatorAgent execute RequestManagerApprovalTool and handle tool timeouts", async () => {
    const risk = await testAgent(RiskReviewerAgent, {
      channels: [AutoApproveChannel.for(BookingApprovalToolApproval)],
    });
    try {
      const riskRun = await risk.run(SAMPLE_INPUT, {
        model: [
          callTool(RequestManagerApprovalTool, {
            bookingId: "AGENT-BK-01",
            amountUsd: 1_800,
          }),
          replyWith(ReviewerVoteDto, {
            department: "risk",
            approved: true,
            confidenceScore: 91,
            rationale: "Manager approved high-value hold",
          }),
        ],
      });
      expect(riskRun.answer).toMatchObject({ department: "risk", confidenceScore: 91 });
      expect(riskRun.toolCalls).toHaveLength(1);
    } finally {
      await risk.close();
    }

    const coordinator = await testAgent(ManagerApprovalCoordinatorAgent, {
      channels: [AutoApproveChannel.for(BookingApprovalToolApproval)],
    });
    try {
      const okRun = await coordinator.run(SAMPLE_INPUT, {
        model: [
          callTool(RequestManagerApprovalTool, {
            bookingId: "AGENT-BK-01",
            amountUsd: 1_800,
          }),
          replyWith(HighValueHoldOutputDto, {
            approvalToken: "APPROVED-AGENT-BK-01-1800",
            approved: true,
          }),
        ],
      });
      expect(okRun.answer).toEqual({
        approvalToken: "APPROVED-AGENT-BK-01-1800",
        approved: true,
      });
    } finally {
      await coordinator.close();
    }

    const timeoutCoordinator = await testAgent(ManagerApprovalCoordinatorAgent, {
      channels: [AutoApproveChannel.for(BookingApprovalToolApproval)],
    });
    try {
      timeoutCoordinator.mockTool(RequestManagerApprovalTool).thenFail(ToolFailure.Timeout);
      const timeoutRun = await timeoutCoordinator.run(SAMPLE_INPUT, {
        model: [
          callTool(RequestManagerApprovalTool, {
            bookingId: "AGENT-BK-01",
            amountUsd: 1_800,
          }),
          replyWith(HighValueHoldOutputDto, {
            approvalToken: "FALLBACK-REJECTED",
            approved: false,
          }),
        ],
      });
      expect(timeoutRun.answer).toEqual({
        approvalToken: "FALLBACK-REJECTED",
        approved: false,
      });
    } finally {
      await timeoutCoordinator.close();
    }
  });

  it("ItineraryBriefAgent produces structured brief and fails closed on exhausted invalid output retries", async () => {
    const briefAgent = await testAgent(ItineraryBriefAgent);
    try {
      const okRun = await briefAgent.run(SAMPLE_INPUT, {
        model: replyWith(ItineraryBriefDto, {
          brief: "Confirmed SFO-JFK flight + NYC Plaza hotel ($1,800).",
        }),
      });
      expect(okRun.answer).toEqual({
        brief: "Confirmed SFO-JFK flight + NYC Plaza hotel ($1,800).",
      });

      await expect(
        briefAgent.run(SAMPLE_INPUT, {
          model: [
            replyWithInvalidAnswer(ItineraryBriefDto, { brief: 123 as unknown as string }),
            replyWithInvalidAnswer(ItineraryBriefDto, { brief: 123 as unknown as string }),
            replyWithInvalidAnswer(ItineraryBriefDto, { brief: 123 as unknown as string }),
          ],
        }),
      ).rejects.toBeInstanceOf(StepError.AgentAnswerInvalid);
    } finally {
      await briefAgent.close();
    }
  });
});
