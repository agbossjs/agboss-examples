import { DatabaseSync } from "node:sqlite";
import { Injectable, type ChannelAsk } from "@agboss/core";
import type { BudgetOwnerExternalTask } from "../channels/budget-owner.external-task.js";

/** One question as the budget owners' inbox holds it: the pause it answers and what is asked. */
export type BudgetOwnerRequest = ChannelAsk<BudgetOwnerExternalTask>;

/**
 * The budget owners' inbox — in production a chat app the owner answers in free text. Here it
 * prints each question once and keeps it in SQLite, with its pause's id (the channel's key:
 * `app.resume({ pauseId, reply })` takes it), so the demo answers by it. `InboxBudgetOwnerChannel`
 * posts to it; tests replace it (`mockService`) and read what was posted.
 */
@Injectable({ effect: "writes-db" })
export class BudgetOwnerInbox {
  constructor(private readonly db: DatabaseSync = new DatabaseSync(":memory:")) {
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS budget_owner_inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        pause_id TEXT NOT NULL
      )`,
    );
  }

  post(request: BudgetOwnerRequest): Promise<void> {
    this.db.prepare("INSERT INTO budget_owner_inbox (pause_id) VALUES (?)").run(request.pauseId);
    const { budgetLine, amountUsd, requester } = request.input;
    console.log(
      `[budget owner] raise ${budgetLine} by $${String(amountUsd)} for ${requester}? — reply to ${request.pauseId}`,
    );
    return Promise.resolve();
  }

  /** How many questions were posted, and the newest one's pause id. */
  posted(): { readonly count: number; readonly latestPauseId: string | undefined } {
    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM budget_owner_inbox").get();
    const latestRow = this.db
      .prepare("SELECT pause_id FROM budget_owner_inbox ORDER BY seq DESC LIMIT 1")
      .get();
    const count = typeof countRow?.cnt === "number" ? countRow.cnt : Number(countRow?.cnt ?? 0);
    const latestPauseId =
      typeof latestRow?.pause_id === "string" ? latestRow.pause_id : undefined;
    return { count, latestPauseId };
  }
}
