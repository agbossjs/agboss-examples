import {
  ChannelOutcome,
  PauseClosedReason,
  type ChannelAsk,
  type ChannelPauseClosedEvent,
} from "@agboss/core";
import { testUnit } from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { CancelFlightCompensationAction } from "../../src/actions/cancel-flight-compensation.action.js";
import { CancelHotelCompensationAction } from "../../src/actions/cancel-hotel-compensation.action.js";
import { CapturePaymentAction } from "../../src/actions/capture-payment.action.js";
import { ConfirmBookingAction } from "../../src/actions/confirm-booking.action.js";
import { FinalizeApprovedHoldAction } from "../../src/actions/finalize-approved-hold.action.js";
import { FinalizeBudgetItineraryAction } from "../../src/actions/finalize-budget-itinerary.action.js";
import { FinalizeQuorumBookingAction } from "../../src/actions/finalize-quorum-booking.action.js";
import { FormatRolledBackBookingAction } from "../../src/actions/format-rolled-back-booking.action.js";
import { RefundPaymentCompensationAction } from "../../src/actions/refund-payment-compensation.action.js";
import { ReserveFlightAction } from "../../src/actions/reserve-flight.action.js";
import { ReserveHotelAction } from "../../src/actions/reserve-hotel.action.js";
import { ComplianceReviewerAgent } from "../../src/agents/compliance-reviewer/compliance-reviewer.agent.js";
import { FinanceReviewerAgent } from "../../src/agents/finance-reviewer/finance-reviewer.agent.js";
import { RiskReviewerAgent } from "../../src/agents/risk-reviewer/risk-reviewer.agent.js";
import { BookingQuorumArbiter } from "../../src/arbiters/booking-quorum/booking-quorum.arbiter.js";
import { SagaApplicationDailyBudget } from "../../src/budgets/saga-application-daily.budget.js";
import { SagaExecutionBudget } from "../../src/budgets/saga-execution.budget.js";
import { SagaTenantDailyBudget } from "../../src/budgets/saga-tenant-daily.budget.js";
import type { BookingApprovalToolApproval } from "../../src/channels/booking-approval.tool-approval.js";
import {
  BookingApprovalChannelSelector,
  ChannelAskMonitorService,
  ChannelInboxService,
  CorporateBookingApprovalChannel,
  getClosedChannelAsks,
  getSentChannelAsks,
  resetChannelRecords,
} from "../../src/channels/corporate-booking-approval.channel.js";
import { SagaOfflineModelProvider } from "../../src/model-providers/saga-offline.model-provider.js";
import { AirlineCompensationCrashError } from "../../src/services/airline-compensation-crash.error.js";
import {
  getResourceState,
  injectTransientCancelFailureOnce,
  resetOperationLedger,
} from "../../src/services/operation-ledger.service.js";
import { PaymentDeclinedError } from "../../src/services/payment-declined.error.js";
import { RequestManagerApprovalTool } from "../../src/tools/request-manager-approval.tool.js";

describe("04-travel-booking-saga — Isolated Component Unit Tests", () => {
  describe("BookingQuorumArbiter (@Arbiter unit runner)", () => {
    const runArbiter = testUnit(BookingQuorumArbiter);

    it("counts department votes with approved=true and confidenceScore >= 80, rejecting low-confidence or unapproved votes", async () => {
      const finAccepted = await runArbiter(FinanceReviewerAgent, {
        department: "finance",
        approved: true,
        confidenceScore: 95,
        rationale: "Within Q4 budget",
      });
      expect(finAccepted.output).toBe(true);

      const compAccepted = await runArbiter(ComplianceReviewerAgent, {
        department: "compliance",
        approved: true,
        confidenceScore: 80,
        rationale: "Policy compliant",
      });
      expect(compAccepted.output).toBe(true);

      const riskLowConfidence = await runArbiter(RiskReviewerAgent, {
        department: "risk",
        approved: true,
        confidenceScore: 79,
        rationale: "Uncertain risk profile",
      });
      expect(riskLowConfidence.output).toBe(false);

      const riskRejected = await runArbiter(RiskReviewerAgent, {
        department: "risk",
        approved: false,
        confidenceScore: 99,
        rationale: "High risk region",
      });
      expect(riskRejected.output).toBe(false);
    });
  });

  describe("Forward, Finalize & Compensation Saga Actions (@Action unit runner)", () => {
    it("reserves, confirms, formats outcomes, and compensates flight, hotel, and payment idempotently", async () => {
      resetOperationLedger();
      const bookingRequest = {
        bookingId: "UNIT-BK-01",
        travelerId: "trav-unit",
        flightCode: "SFO-JFK-100",
        hotelCode: "NYC-PLAZA-1",
        totalAmountUsd: 1_200,
        simulatePaymentDecline: false,
      };

      const runReserveFlight = testUnit(ReserveFlightAction);
      const { output: flight } = await runReserveFlight({
        request: bookingRequest,
      });
      expect(flight.flightReservationId).toBe("FLIGHT-UNIT-BK-01");
      expect(getResourceState("airline", "FLIGHT-UNIT-BK-01")).toBe("RESERVED");

      const runReserveHotel = testUnit(ReserveHotelAction);
      const { output: hotel } = await runReserveHotel({
        request: bookingRequest,
        flight,
      });
      expect(hotel.hotelReservationId).toBe("HOTEL-UNIT-BK-01");
      expect(getResourceState("hotel", "HOTEL-UNIT-BK-01")).toBe("RESERVED");

      const runCapturePayment = testUnit(CapturePaymentAction);
      const { output: payment } = await runCapturePayment({
        request: bookingRequest,
        flight,
        hotel,
      });
      expect(payment.paymentTransactionId).toBe("PAY-UNIT-BK-01");
      expect(getResourceState("payments", "PAY-UNIT-BK-01")).toBe("AUTHORIZED");

      await expect(
        runCapturePayment({
          request: { ...bookingRequest, bookingId: "UNIT-DECLINE", simulatePaymentDecline: true },
          flight,
          hotel,
        }),
      ).rejects.toThrow(PaymentDeclinedError);

      const runConfirm = testUnit(ConfirmBookingAction);
      const { output: confirmed } = await runConfirm({
        request: bookingRequest,
        flight,
        hotel,
        payment,
      });
      expect(confirmed.status).toBe("CONFIRMED");
      expect(getResourceState("airline", "FLIGHT-UNIT-BK-01")).toBe("CONFIRMED");
      expect(getResourceState("hotel", "HOTEL-UNIT-BK-01")).toBe("CONFIRMED");

      const runRefundPayment = testUnit(RefundPaymentCompensationAction);
      await runRefundPayment({ payment });
      expect(getResourceState("payments", "PAY-UNIT-BK-01")).toBe("VOIDED");

      const runCancelHotel = testUnit(CancelHotelCompensationAction);
      await runCancelHotel({
        request: bookingRequest,
        hotel,
      });
      expect(getResourceState("hotel", "HOTEL-UNIT-BK-01")).toBe("RELEASED");

      injectTransientCancelFailureOnce("UNIT-BK-01");
      const runCancelFlight = testUnit(CancelFlightCompensationAction);
      await expect(
        runCancelFlight({
          request: bookingRequest,
          flight,
        }),
      ).rejects.toThrow(AirlineCompensationCrashError);

      await runCancelFlight({
        request: bookingRequest,
        flight,
      });
      expect(getResourceState("airline", "FLIGHT-UNIT-BK-01")).toBe("RELEASED");

      const runFinalizeHold = testUnit(FinalizeApprovedHoldAction);
      const approvedHold = await runFinalizeHold({
        request: bookingRequest,
        flight,
        hotel,
        hold: { approved: true, approvalToken: "APPROVED-1" },
      });
      expect(approvedHold.output.status).toBe("CONFIRMED");

      const rejectedHold = await runFinalizeHold({
        request: bookingRequest,
        flight,
        hotel,
        hold: { approved: false, approvalToken: "REJECTED-1" },
      });
      expect(rejectedHold.output.status).toBe("REJECTED");

      const runFinalizeBrief = testUnit(FinalizeBudgetItineraryAction);
      const briefRes = await runFinalizeBrief({
        request: bookingRequest,
        flight,
        hotel,
        brief: { brief: "SFO to JFK executive brief" },
      });
      expect(briefRes.output.summary).toBe("SFO to JFK executive brief");

      const runFinalizeQuorum = testUnit(FinalizeQuorumBookingAction);
      const quorumRes = await runFinalizeQuorum({
        request: bookingRequest,
        flight,
        hotel,
        votes: [
          { department: "finance", approved: true, confidenceScore: 95, rationale: "OK" },
          { department: "compliance", approved: true, confidenceScore: 90, rationale: "OK" },
        ],
      });
      expect(quorumRes.output.status).toBe("CONFIRMED_BY_QUORUM");
      expect(quorumRes.output.summary).toContain("finance, compliance");

      const runFormatRollback = testUnit(FormatRolledBackBookingAction);
      const rolledBack = await runFormatRollback({
        request: bookingRequest,
        flight,
        hotel,
      });
      expect(rolledBack.output.status).toBe("ROLLED_BACK");
    });
  });

  describe("RequestManagerApprovalTool, Channels, Selector, Provider & Budgets", () => {
    it("executes RequestManagerApprovalTool, channel inbox/selector, offline provider, and @Budget limits", async () => {
      const runApprovalTool = testUnit(RequestManagerApprovalTool);
      const { output } = await runApprovalTool({
        bookingId: "UNIT-HOLD-01",
        amountUsd: 4_500,
      });
      expect(output).toEqual({
        approvalToken: "APPROVED-UNIT-HOLD-01-4500",
        approved: true,
      });

      resetChannelRecords();
      const inbox = new ChannelInboxService();
      const monitor = new ChannelAskMonitorService();
      const channel = new CorporateBookingApprovalChannel(inbox);
      const selector = testUnit(BookingApprovalChannelSelector);

      expect((await selector.run((s) => s.selectChannel())).output).toBe(
        CorporateBookingApprovalChannel,
      );

      const askOutcome = await channel.send({
        pauseId: "pause-unit-1",
        input: { bookingId: "UNIT-HOLD-01", amountUsd: 4_500 },
        toolCall: { summary: "Hold $4,500" },
        assignees: ["manager"],
      } as unknown as ChannelAsk<BookingApprovalToolApproval>);
      expect(askOutcome).toEqual(ChannelOutcome.awaitReply());
      await monitor.waitForSent(1);
      expect(getSentChannelAsks()).toHaveLength(1);

      const closeEvent = {
        pauseId: "pause-unit-1",
        reason: PauseClosedReason.Answered,
        deliveryId: "deliv-unit-1",
      } as ChannelPauseClosedEvent<BookingApprovalToolApproval>;
      await channel.onPauseClosed(closeEvent);
      await channel.onPauseClosed(closeEvent);
      expect(getClosedChannelAsks()).toHaveLength(1);

      const provider = new SagaOfflineModelProvider(monitor);
      const providerResp = await provider.complete({
        model: "saga-model",
        messages: [
          { role: "system", text: "Itinerary Brief Agent" },
          { role: "user", text: JSON.stringify({ bookingId: "UNIT-HOLD-01", totalAmountUsd: 1200 }) },
        ],
        tools: [{ name: "answer-itinerary-brief-dto", description: "answer", schema: {} }],
      });
      expect(providerResp.toolCalls).toHaveLength(1);

      expect((await testUnit(SagaApplicationDailyBudget).run((b) => b.maxSpend())).output).toEqual(
        usd(50),
      );
      expect((await testUnit(SagaTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
        usd(20),
      );
      expect((await testUnit(SagaExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
        usd(0.5),
      );
    });
  });
});
