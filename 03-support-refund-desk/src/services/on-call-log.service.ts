import { DatabaseSync } from "node:sqlite";
import { Injectable } from "@agboss/core";

/** The on-call log: one line per pause event, deduplicated by deliveryId in SQLite. */
@Injectable({
  effect: "writes-idempotent",
  reason: "on-call log deduplicates pause notices by deliveryId in SQLite",
})
export class OnCallLogService {
  readonly #db = new DatabaseSync(":memory:");

  constructor() {
    this.#db.exec(`
      CREATE TABLE on_call_lines (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        delivery_id TEXT UNIQUE,
        line TEXT NOT NULL
      );
    `);
  }

  writeOnce(deliveryId: string, line: string): void {
    this.#db
      .prepare("INSERT OR IGNORE INTO on_call_lines (delivery_id, line) VALUES (?, ?)")
      .run(deliveryId, line);
  }

  write(line: string): void {
    this.#db.prepare("INSERT INTO on_call_lines (delivery_id, line) VALUES (NULL, ?)").run(line);
  }

  lines(): readonly string[] {
    const rows = this.#db
      .prepare("SELECT line FROM on_call_lines ORDER BY seq ASC")
      .all() as { line: string }[];
    return rows.map((row) => row.line);
  }
}
