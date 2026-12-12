import { ChannelListener, type ChannelListenerClosedEvent, type ChannelListenerHandler, type ChannelListenerOpenedEvent } from "@agboss/core";
import { OnCallLogService } from "../services/on-call-log.service.js";

/**
 * Every pause of the application, whoever asked it: two lines on the on-call log, "opened" and
 * "closed" with the reason (answered, expired, cancelled, …). A notice is delivered at least once,
 * so a redelivered one — the same `deliveryId` — is deduplicated in `OnCallLogService`'s SQLite table.
 */
@ChannelListener({ name: "refund-desk-pause-listener", deps: [OnCallLogService] })
export class RefundDeskPauseListener implements ChannelListenerHandler {
  constructor(private readonly log: OnCallLogService) {}

  onPauseOpened(event: ChannelListenerOpenedEvent): Promise<void> {
    this.log.writeOnce(event.deliveryId, `opened ${event.channel ?? "-"} ${event.pauseKey}`);
    return Promise.resolve();
  }

  onPauseClosed(event: ChannelListenerClosedEvent): Promise<void> {
    const by = event.actor === undefined ? "" : ` by ${event.actor.id}`;
    this.log.writeOnce(
      event.deliveryId,
      `closed ${event.channel ?? "-"} ${event.pauseKey}: ${event.reason}${by}`,
    );
    return Promise.resolve();
  }
}
