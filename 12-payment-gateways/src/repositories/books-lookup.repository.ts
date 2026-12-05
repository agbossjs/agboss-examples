import { readFileSync } from "node:fs";
import { Injectable } from "@agboss/core";
import { SqliteConnection } from "@agboss/core/stores";
import { PaymentOwnershipError } from "../services/payment-books.service.js";

const SCHEMA: string = readFileSync(new URL("../sql/books.sql", import.meta.url), "utf8");

/** Read-only payment ownership check for idempotent event and compensation actions. */
@Injectable({ effect: "reads", deps: [SqliteConnection] })
export class BooksLookupRepository {
  constructor(private readonly sqliteConnection: SqliteConnection) {
    sqliteConnection.ensureSchema("payment-gateways-books-v2", SCHEMA);
  }

  assertOrdersPayment(tenantId: string, orderId: string, paymentId: string): void {
    const row = this.sqliteConnection.database
      .prepare("SELECT order_id AS orderId FROM order_payments WHERE tenant_id = ? AND payment_id = ?")
      .get(tenantId, paymentId);
    if (row?.["orderId"] !== orderId) throw new PaymentOwnershipError(orderId);
  }
}
