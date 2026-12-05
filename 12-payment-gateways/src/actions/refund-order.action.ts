import { Action, Idempotency, TenantContext, type ActionHandler, type InputOf } from "@agboss/core";
import { PaymentDto } from "../dto/payment.dto.js";
import { GatewayPayments } from "../gateway-payments.js";
import { BooksLookupRepository } from "../repositories/books-lookup.repository.js";

/** The charge's undo: the payment's first refund (`refund:<payment>:1`, every path's key). */
@Action({
  name: "refund-order-action",
  description: "Refunds the order's payment",
  effect: "idempotent",
  input: { payment: PaymentDto },
  deps: [GatewayPayments, BooksLookupRepository, TenantContext, Idempotency],
})
export class RefundOrderAction implements ActionHandler<RefundOrderAction> {
  constructor(
    private readonly gatewayPayments: GatewayPayments,
    private readonly booksLookupRepository: BooksLookupRepository,
    private readonly tenantContext: TenantContext,
    readonly _idempotency: Idempotency,
  ) {}

  async execute(input: InputOf<RefundOrderAction>): Promise<void> {
    const { orderId, paymentId, amountCents } = input.payment;
    this.booksLookupRepository.assertOrdersPayment(this.tenantContext.tenantId, orderId, paymentId);
    await this.gatewayPayments.refund({ orderId, paymentId, amountCents, refundNumber: 1 });
  }
}
