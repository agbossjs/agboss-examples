import { readFileSync } from "node:fs";
import { Injectable } from "@agboss/core";
import { SqliteConnection } from "@agboss/core/stores";
import { ChargeOwnershipError } from "../services/order-book.service.js";

const SCHEMA: string = readFileSync(new URL("../sql/orders.sql", import.meta.url), "utf8");

/** Read-only order ownership lookup for idempotent compensation steps. */
@Injectable({ effect: "reads", deps: [SqliteConnection] })
export class OrderBookLookupRepository {
  constructor(private readonly sqliteConnection: SqliteConnection) {
    sqliteConnection.ensureSchema("safe-payments-orders-v2", SCHEMA);
  }

  assertOrdersCharge(tenantId: string, orderId: string, chargeId: string): void {
    const row = this.sqliteConnection.database
      .prepare("SELECT charge_id AS chargeId FROM orders WHERE tenant_id = ? AND order_id = ?")
      .get(tenantId, orderId);
    if (row?.chargeId !== chargeId) throw new ChargeOwnershipError(orderId);
  }
}
