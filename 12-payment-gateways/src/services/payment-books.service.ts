import { Idempotency, Injectable, TenantContext } from "@agboss/core";
import { hours } from "@agboss/core/units";
import { BooksLookupRepository } from "../repositories/books-lookup.repository.js";
import { BooksRepository } from "../repositories/books.repository.js";

/**
 * The shop's record of which order each gateway payment belongs to — written when the charge
 * completes, read before every refund and capture. A payment id comes from a caller (an operator's
 * form, a customer's request): it moves money only when the shop's own books tie it to that order
 * and that tenant, never on the caller's word (an IDOR otherwise).
 */
@Injectable({
  effect: "writes-idempotent",
  reason: "books order payment inside Idempotency.runOnce under payment:<id>",
  deps: [Idempotency, BooksRepository, BooksLookupRepository, TenantContext],
})
export class PaymentBooksService {
  constructor(
    private readonly idempotency: Idempotency,
    private readonly booksRepository: BooksRepository,
    private readonly booksLookupRepository: BooksLookupRepository,
    private readonly tenantContext: TenantContext,
  ) {}

  /** Books the order's payment, once (`runOnce` under `payment:<id>`). */
  async book(orderId: string, paymentId: string): Promise<void> {
    const { tenantId } = this.tenantContext;
    await this.idempotency.runOnce({
      name: "book-payment",
      // agbossjs/agboss#825: the payment booked for this order — the same payment for another order is a conflict
      key: `payment:${paymentId}`,
      fingerprint: { orderId },
      ttl: hours(48),
      execute: () => this.booksRepository.bookPayment({ paymentId, orderId, tenantId }),
    });
  }

  /** Throws `PaymentOwnershipError` (the lookup's) unless the payment is this tenant's order's. */
  assertOrdersPayment(orderId: string, paymentId: string): void {
    this.booksLookupRepository.assertOrdersPayment(this.tenantContext.tenantId, orderId, paymentId);
  }
}
