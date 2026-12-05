import { DatabaseSync } from "node:sqlite";
import { Injectable } from "@agboss/core";

/** One approval request as the approver's inbox holds it: the pause it answers and the question. */
export interface ApprovalRequest {
  /** The pause's id — what `app.resume({ pauseId, reply })` takes; the channel's own key. */
  readonly pauseId: string;
  readonly supplier: string;
  readonly itemDescription: string;
  readonly amountUsd: number;
}

/**
 * The approvers' inbox — in production a chat app or an e-mail queue that the person answers in
 * free text. Here it prints each request once and keeps it in SQLite, so the demo and the tests can
 * answer it by its pause id. `ConsoleApproverChannel` posts to it; tests read or replace it (`mockService`).
 */
@Injectable({ effect: "writes-db" })
export class ApproverInbox {
  constructor(private readonly db: DatabaseSync = new DatabaseSync(":memory:")) {
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS approver_inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        pause_id TEXT NOT NULL,
        supplier TEXT NOT NULL,
        item_description TEXT NOT NULL,
        amount_usd REAL NOT NULL
      )`,
    );
  }

  post(request: ApprovalRequest): Promise<void> {
    this.db
      .prepare(
        "INSERT INTO approver_inbox (pause_id, supplier, item_description, amount_usd) VALUES (?, ?, ?, ?)",
      )
      .run(request.pauseId, request.supplier, request.itemDescription, request.amountUsd);
    console.log(
      `[approval] ${request.supplier}: ${request.itemDescription}, $${String(request.amountUsd)} — reply to ${request.pauseId}`,
    );
    return Promise.resolve();
  }

  /** The newest request posted, if any. */
  latest(): ApprovalRequest | undefined {
    const row = this.db
      .prepare(
        "SELECT pause_id, supplier, item_description, amount_usd FROM approver_inbox ORDER BY seq DESC LIMIT 1",
      )
      .get();
    if (
      row === undefined ||
      typeof row.pause_id !== "string" ||
      typeof row.supplier !== "string" ||
      typeof row.item_description !== "string" ||
      typeof row.amount_usd !== "number"
    ) {
      return undefined;
    }
    return {
      pauseId: row.pause_id,
      supplier: row.supplier,
      itemDescription: row.item_description,
      amountUsd: row.amount_usd,
    };
  }
}
