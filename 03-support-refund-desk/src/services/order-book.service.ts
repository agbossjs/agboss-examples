import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Injectable } from "@agboss/core";

export interface OrderRecord {
  readonly orderId: string;
  readonly tenantId: string;
  readonly customerEmail: string;
  readonly customerPhone: string;
  readonly ticketId: string;
  readonly item: string;
  readonly amountUsd: number;
  readonly daysSincePurchase: number;
  readonly status: string;
}

export interface RecordedToolOperation {
  readonly kind: "lookup" | "refund";
  readonly orderId: string;
  readonly tenantId: string;
  readonly receivedEmail: string;
  readonly amountUsd: number;
  readonly idempotencyKey: string;
}

const FIXTURES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");
const ORDERS_DATA: readonly OrderRecord[] = JSON.parse(
  readFileSync(join(FIXTURES_DIR, "orders.json"), "utf8"),
) as readonly OrderRecord[];

export const orderLedgerDb = new DatabaseSync(":memory:");
orderLedgerDb.exec(`
  CREATE TABLE IF NOT EXISTS tool_operations (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    order_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    received_email TEXT NOT NULL,
    amount_usd REAL NOT NULL,
    idempotency_key TEXT NOT NULL
  );
`);

export function getRecordedToolOperations(): readonly RecordedToolOperation[] {
  const rows = orderLedgerDb
    .prepare(
      `SELECT kind, order_id, tenant_id, received_email, amount_usd, idempotency_key
       FROM tool_operations ORDER BY seq ASC`,
    )
    .all() as {
    kind: "lookup" | "refund";
    order_id: string;
    tenant_id: string;
    received_email: string;
    amount_usd: number;
    idempotency_key: string;
  }[];
  return rows.map((row) => ({
    kind: row.kind,
    orderId: row.order_id,
    tenantId: row.tenant_id,
    receivedEmail: row.received_email,
    amountUsd: row.amount_usd,
    idempotencyKey: row.idempotency_key,
  }));
}

export function resetRecordedToolOperations(): void {
  orderLedgerDb.exec("DELETE FROM tool_operations;");
}

@Injectable({ effect: "reads" })
export class OrderBookService {
  findById(orderId: string): OrderRecord | undefined {
    return ORDERS_DATA.find((entry) => entry.orderId === orderId);
  }

  recordLookup(order: OrderRecord, receivedEmail: string, idempotencyKey: string): void {
    orderLedgerDb
      .prepare(
        `INSERT INTO tool_operations (kind, order_id, tenant_id, received_email, amount_usd, idempotency_key)
         VALUES ('lookup', ?, ?, ?, ?, ?)`,
      )
      .run(order.orderId, order.tenantId, receivedEmail, order.amountUsd, idempotencyKey);
  }
}
