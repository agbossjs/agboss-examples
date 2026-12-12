import { DatabaseSync } from "node:sqlite";
import { Injectable } from "@agboss/core";

export interface PostedApproval {
  readonly approver: "approver" | "senior-approver";
  /** The channel's right to answer: only the channel has it, never `result.pending`. */
  readonly pauseId: string;
  readonly orderId: string;
  readonly amountUsd: number;
  readonly customerEmail: string;
  readonly reason: string;
}

/**
 * The approvers' inbox, standing in for a chat or a ticket queue: stored in SQLite so no
 * in-process mutable collection lives on the service instance.
 */
@Injectable({
  effect: "writes-idempotent",
  reason: "approver inbox deduplicates posted pauses by pauseId in SQLite",
})
export class ApprovalInboxService {
  readonly #db = new DatabaseSync(":memory:");

  constructor() {
    this.#db.exec(`
      CREATE TABLE posted_approvals (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        approver TEXT NOT NULL,
        pause_id TEXT NOT NULL UNIQUE,
        order_id TEXT NOT NULL,
        amount_usd REAL NOT NULL,
        customer_email TEXT NOT NULL,
        reason TEXT NOT NULL
      );
      CREATE TABLE inbox_notes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        line TEXT NOT NULL UNIQUE
      );
    `);
  }

  post(approval: PostedApproval): void {
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO posted_approvals
         (approver, pause_id, order_id, amount_usd, customer_email, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        approval.approver,
        approval.pauseId,
        approval.orderId,
        approval.amountUsd,
        approval.customerEmail,
        approval.reason,
      );
  }

  posted(): readonly PostedApproval[] {
    const rows = this.#db
      .prepare(
        `SELECT approver, pause_id, order_id, amount_usd, customer_email, reason
         FROM posted_approvals ORDER BY seq ASC`,
      )
      .all() as {
      approver: PostedApproval["approver"];
      pause_id: string;
      order_id: string;
      amount_usd: number;
      customer_email: string;
      reason: string;
    }[];
    return rows.map((row) => ({
      approver: row.approver,
      pauseId: row.pause_id,
      orderId: row.order_id,
      amountUsd: row.amount_usd,
      customerEmail: row.customer_email,
      reason: row.reason,
    }));
  }

  /** A reminder or a notice of an extension, as the approver's inbox shows it. */
  note(line: string): void {
    this.#db.prepare("INSERT OR IGNORE INTO inbox_notes (line) VALUES (?)").run(line);
  }

  notes(): readonly string[] {
    const rows = this.#db
      .prepare("SELECT line FROM inbox_notes ORDER BY seq ASC")
      .all() as { line: string }[];
    return rows.map((row) => row.line);
  }

  newest(approver: PostedApproval["approver"]): PostedApproval | undefined {
    return this.posted().filter((entry) => entry.approver === approver).at(-1);
  }
}
