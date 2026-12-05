import { Injectable } from "@agboss/core";
import { orderLedgerDb, type OrderRecord } from "./order-book.service.js";

@Injectable({
  effect: "writes-idempotent",
  reason: "refund ledger deduplicates refund rows by idempotencyKey in SQLite",
})
export class RefundLedgerService {
  issueRefund(
    order: OrderRecord,
    receivedEmail: string,
    amountUsd: number,
    idempotencyKey: string,
  ): { refundId: string; status: string } {
    const existing = orderLedgerDb
      .prepare(
        `SELECT seq FROM tool_operations WHERE kind = 'refund' AND idempotency_key = ? LIMIT 1`,
      )
      .get(idempotencyKey) as { seq: number } | undefined;
    if (existing !== undefined) {
      return {
        refundId: `REF-${order.orderId}-${String(existing.seq)}`,
        status: "refunded",
      };
    }
    const res = orderLedgerDb
      .prepare(
        `INSERT INTO tool_operations (kind, order_id, tenant_id, received_email, amount_usd, idempotency_key)
         VALUES ('refund', ?, ?, ?, ?, ?)`,
      )
      .run(order.orderId, order.tenantId, receivedEmail, amountUsd, idempotencyKey);
    return {
      refundId: `REF-${order.orderId}-${String(res.lastInsertRowid)}`,
      status: "refunded",
    };
  }
}
