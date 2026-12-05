import { Injectable } from "@agboss/core";
import { StubGatewayClient } from "../../stub/stub-gateway.client.js";
import type { StubMovement } from "../../stub/stub-gateway.types.js";
import type { PaymentRefund } from "../payment-operations.js";
import { PAYMENT_OPERATIONS_DEPS, RightPaymentOperations } from "../right-payment-operations.js";

/**
 * WRONG (PS10): the undo refunds by a plain client call, bypassing Idempotency.sendOnce. The undo
 * runs again when its holder dies after the refund and before the undo is marked done: a second refund.
 */
@Injectable({ deps: PAYMENT_OPERATIONS_DEPS })
export class PlainRefundPaymentOperations extends RightPaymentOperations {
  override refund(refund: PaymentRefund): Promise<StubMovement> {
    return new StubGatewayClient(this.stubGatewayService.baseUrl).refund(
      refund.chargeId,
      refund.amountCents,
    );
  }
}
