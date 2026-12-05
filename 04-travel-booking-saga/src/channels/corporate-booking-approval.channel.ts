import { EventEmitter, once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import {
  Channel,
  ChannelOutcome,
  ChannelSelector,
  Injectable,
  type ChannelAsk,
  type ChannelPauseClosedEvent,
  type PauseClosedReason,
} from "@agboss/core";
import { days } from "@agboss/core/units";
import { BookingApprovalToolApproval } from "./booking-approval.tool-approval.js";

export interface RecordedPauseAsk {
  readonly pauseId: string;
  readonly summary: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Set only on the send of a reassignment (`ChannelAsk.assignees`): who the question is for now. */
  readonly assignee: string | undefined;
  /** Set only on the send of a reassignment (`ChannelAsk.replaces`): the old message's pause id. */
  readonly replacesPauseId: string | undefined;
}

/** What the approval message's owner learns when a pause closes: the reason, once per notice. */
export interface RecordedPauseClose {
  readonly pauseId: string;
  readonly reason: PauseClosedReason;
  readonly deliveryId: string;
}

const channelDb = new DatabaseSync(":memory:");
channelDb.exec(`
  CREATE TABLE sent_asks (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    pause_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    arguments_json TEXT NOT NULL,
    assignee TEXT,
    replaces_pause_id TEXT
  );
  CREATE TABLE closed_asks (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    pause_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    delivery_id TEXT NOT NULL UNIQUE
  );
`);

export function resetChannelRecords(): void {
  channelDb.exec(`
    DELETE FROM sent_asks;
    DELETE FROM closed_asks;
  `);
}

export function getSentChannelAsks(): readonly RecordedPauseAsk[] {
  const rows = channelDb
    .prepare(
      `SELECT pause_id, summary, arguments_json, assignee, replaces_pause_id
       FROM sent_asks ORDER BY seq ASC`,
    )
    .all() as {
    pause_id: string;
    summary: string;
    arguments_json: string;
    assignee: string | null;
    replaces_pause_id: string | null;
  }[];
  return rows.map((row) => ({
    pauseId: row.pause_id,
    summary: row.summary,
    arguments: JSON.parse(row.arguments_json) as Readonly<Record<string, unknown>>,
    assignee: row.assignee ?? undefined,
    replacesPauseId: row.replaces_pause_id ?? undefined,
  }));
}

export function getClosedChannelAsks(): readonly RecordedPauseClose[] {
  const rows = channelDb
    .prepare(
      `SELECT pause_id, reason, delivery_id
       FROM closed_asks ORDER BY seq ASC`,
    )
    .all() as {
    pause_id: string;
    reason: PauseClosedReason;
    delivery_id: string;
  }[];
  return rows.map((row) => ({
    pauseId: row.pause_id,
    reason: row.reason,
    deliveryId: row.delivery_id,
  }));
}

const channelEvents = new EventEmitter();

export async function waitForChannelClose(): Promise<void> {
  while (getClosedChannelAsks().length === 0) {
    await once(channelEvents, "close");
  }
}

export async function waitForChannelAskSent(count = 1): Promise<void> {
  while (getSentChannelAsks().length < count) {
    await once(channelEvents, "ask");
  }
}

@Injectable({
  effect: "writes-idempotent",
  reason: "channel inbox records sent asks and deduplicates close notices by deliveryId in SQLite",
})
export class ChannelInboxService {
  recordSent(ask: RecordedPauseAsk): void {
    channelDb
      .prepare(
        `INSERT INTO sent_asks (pause_id, summary, arguments_json, assignee, replaces_pause_id)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        ask.pauseId,
        ask.summary,
        JSON.stringify(ask.arguments),
        ask.assignee ?? null,
        ask.replacesPauseId ?? null,
      );
    channelEvents.emit("ask");
  }

  recordClosed(close: RecordedPauseClose): void {
    channelDb
      .prepare(
        `INSERT OR IGNORE INTO closed_asks (pause_id, reason, delivery_id)
         VALUES (?, ?, ?)`,
      )
      .run(close.pauseId, close.reason, close.deliveryId);
    channelEvents.emit("close");
  }
}

@Injectable({ effect: "reads" })
export class ChannelAskMonitorService {
  waitForSent(count = 1): Promise<void> {
    return waitForChannelAskSent(count);
  }
}

/** What both approval channels do: record the ask, learn of every close. */
abstract class BookingApprovalChannelBase {
  constructor(protected readonly inbox: ChannelInboxService) {}

  send(
    ask: ChannelAsk<BookingApprovalToolApproval>,
  ): Promise<ChannelOutcome<BookingApprovalToolApproval>> {
    this.inbox.recordSent({
      pauseId: ask.pauseId,
      summary: ask.toolCall?.summary ?? "",
      arguments: { ...ask.input },
      assignee: ask.assignees?.[0],
      replacesPauseId: ask.replaces?.pauseId,
    });
    return Promise.resolve(ChannelOutcome.awaitReply());
  }

  onPauseClosed(event: ChannelPauseClosedEvent<BookingApprovalToolApproval>): Promise<void> {
    this.inbox.recordClosed({
      pauseId: event.pauseId,
      reason: event.reason,
      deliveryId: event.deliveryId,
    });
    return Promise.resolve();
  }
}

@Channel({
  name: "corporate-booking-approval-channel",
  description:
    "Posts high-value travel hold approvals and closes the message when the pause closes, whoever closed it",
  deps: [ChannelInboxService],
  target: BookingApprovalToolApproval,
  ttl: days(14),
})
export class CorporateBookingApprovalChannel extends BookingApprovalChannelBase {}

/** The deputy's route: where `app.reassignPause({ channel })` moves an approval when the manager is away. */
@Channel({
  name: "deputy-booking-approval-channel",
  description: "Posts the high-value hold approval to the deputy when the travel manager is away",
  deps: [ChannelInboxService],
  target: BookingApprovalToolApproval,
  ttl: days(14),
})
export class DeputyBookingApprovalChannel extends BookingApprovalChannelBase {}

/** New approvals go to the travel manager's channel; a reassignment names the deputy's. */
@ChannelSelector({
  name: "booking-approval-channel-selector",
  description: "Picks the travel manager's channel for a new approval",
  target: BookingApprovalToolApproval,
})
export class BookingApprovalChannelSelector {
  selectChannel(): typeof CorporateBookingApprovalChannel {
    return CorporateBookingApprovalChannel;
  }
}
