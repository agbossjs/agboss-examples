import {
  ChannelOutcome,
  PauseClosedReason,
  PauseExpiration,
  type ChannelAsk,
  type ChannelListenerClosedEvent,
  type ChannelListenerOpenedEvent,
  type ChannelPauseExpiringEvent,
  type ChannelPauseTimeoutChangedEvent,
} from "@agboss/core";
import { describe, expect, it } from "vitest";
import { OnCallRefundApproverChannel } from "../../src/channels/on-call-refund-approver.channel.js";
import { OnCallSeniorApproverChannel } from "../../src/channels/on-call-senior-approver.channel.js";
import type { RefundApproverExternalTask } from "../../src/channels/refund-approver.external-task.js";
import { SeniorRefundApproverExternalTask } from "../../src/channels/senior-refund-approver.external-task.js";
import { RefundDeskPauseListener } from "../../src/listeners/refund-desk.pause-listener.js";
import { ApprovalInboxService } from "../../src/services/approval-inbox.service.js";
import { OnCallLogService } from "../../src/services/on-call-log.service.js";

describe("Approval Channels, Senior ExternalTask Expiry & Pause Listener", () => {
  it("posts asks, expiry reminders, and deadline updates to ApprovalInboxService", async () => {
    const inbox = new ApprovalInboxService();
    const leadChannel = new OnCallRefundApproverChannel(inbox);
    const seniorChannel = new OnCallSeniorApproverChannel(inbox);

    const leadOutcome = await leadChannel.send({
      pauseId: "pause-lead-1",
      input: {
        orderId: "ORD-1002",
        amountUsd: 1450,
        customerEmail: "alice.synth@example.com",
        reason: "Over $500 cap",
      },
    } as ChannelAsk<RefundApproverExternalTask>);
    expect(leadOutcome).toEqual(ChannelOutcome.awaitReply());

    const seniorOutcome = await seniorChannel.send({
      pauseId: "pause-senior-1",
      input: {
        orderId: "ORD-1002",
        amountUsd: 1450,
        customerEmail: "alice.synth@example.com",
        reason: "Escalated after primary expiry",
      },
    } as ChannelAsk<SeniorRefundApproverExternalTask>);
    expect(seniorOutcome).toEqual(ChannelOutcome.awaitReply());

    await leadChannel.onPauseExpiring({
      pauseId: "pause-lead-1",
      deliveryId: "deliv-remind-1",
      expiresAt: new Date("2026-05-01T12:00:00.000Z"),
      input: {
        orderId: "ORD-1002",
        amountUsd: 1450,
        customerEmail: "alice.synth@example.com",
        reason: "Over $500 cap",
      },
    } as ChannelPauseExpiringEvent<RefundApproverExternalTask>);

    await leadChannel.onPauseTimeoutChanged({
      pauseId: "pause-lead-1",
      deliveryId: "deliv-extend-1",
      expiresAt: undefined,
      input: {
        orderId: "ORD-1002",
        amountUsd: 1450,
        customerEmail: "alice.synth@example.com",
        reason: "Over $500 cap",
      },
    } as unknown as ChannelPauseTimeoutChangedEvent<RefundApproverExternalTask>);

    expect(inbox.posted().map((item) => [item.approver, item.pauseId])).toEqual([
      ["approver", "pause-lead-1"],
      ["senior-approver", "pause-senior-1"],
    ]);
    expect(inbox.notes()).toEqual([
      "reminder: ORD-1002 expires at 2026-05-01T12:00:00.000Z (deliv-remind-1)",
      "extended: ORD-1002 until no deadline",
    ]);
  });

  it("declines automatically when SeniorRefundApproverExternalTask expires without a reply", () => {
    const task = new SeniorRefundApproverExternalTask();
    expect(task.onExpired()).toEqual(
      PauseExpiration.decide({
        approved: false,
        comment: "nobody answered in time: declined by the desk",
      }),
    );
  });

  it("records pause open/close lines in OnCallLogService and deduplicates redeliveries", async () => {
    const log = new OnCallLogService();
    const listener = new RefundDeskPauseListener(log);

    const openEvent = {
      deliveryId: "deliv-open-1",
      channel: "on-call-refund-approver-channel",
      pauseKey: "pause-key-1",
    } as ChannelListenerOpenedEvent;
    await listener.onPauseOpened(openEvent);
    await listener.onPauseOpened(openEvent);

    const closeEvent = {
      deliveryId: "deliv-close-1",
      channel: undefined,
      pauseKey: "pause-key-1",
      reason: PauseClosedReason.Answered,
      actor: { id: "lead-anna" },
    } as unknown as ChannelListenerClosedEvent;
    await listener.onPauseClosed(closeEvent);

    expect(log.lines()).toEqual([
      "opened on-call-refund-approver-channel pause-key-1",
      "closed - pause-key-1: answered by lead-anna",
    ]);
  });
});
