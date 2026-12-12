import { Action, Idempotency, TenantContext, type ActionHandler, type InputOf } from "@agboss/core";
import { hours } from "@agboss/core/units";
import { PaymentDto } from "../dto/payment.dto.js";
import { PaymentOperations } from "../payments/payment-operations.js";
import { OrderBookLookupRepository } from "../repositories/order-book-lookup.repository.js";
import { OrderBookRepository } from "../repositories/order-book.repository.js";

/**
 * The charge's undo: refunds the payment less the restocking fee — the first refund of it
 * (`refund:<charge>:1`), the key every path that refunds it uses (PS19) — and books the refund on
 * the order's row.
 */
@Action({
  name: "refund-order-action",
  description: "Refunds the order's payment",
  effect: "idempotent",
  input: { payment: PaymentDto },
  deps: [PaymentOperations, OrderBookLookupRepository, OrderBookRepository, Idempotency, TenantContext],
})
export class RefundOrderAction implements ActionHandler<RefundOrderAction> {
  constructor(
    private readonly paymentOperations: PaymentOperations,
    private readonly orderBookLookupRepository: OrderBookLookupRepository,
    private readonly orderBookRepository: OrderBookRepository,
    private readonly idempotency: Idempotency,
    private readonly tenantContext: TenantContext,
  ) {}

  async execute(input: InputOf<RefundOrderAction>): Promise<void> {
    const { orderId, chargeId, refundableCents: amountCents } = input.payment;
    const tenantId = this.tenantContext.tenantId;
    // the charge id is the caller's word: it moves only the order's own charge, by the shop's books
    this.orderBookLookupRepository.assertOrdersCharge(tenantId, orderId, chargeId);
    await this.paymentOperations.refund({ chargeId, amountCents, refundNumber: 1 });
    const businessKey = `refund:${chargeId}:1`;
    const change = { status: "refunded", heldDeltaCents: -amountCents };
    await this.idempotency.runOnce({
      name: "book-refund",
      key: businessKey,
      fingerprint: { orderId, change },
      ttl: hours(48),
      execute: () => this.orderBookRepository.book(tenantId, businessKey, orderId, change),
    });
  }
}
