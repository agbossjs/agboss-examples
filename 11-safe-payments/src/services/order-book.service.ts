import { Idempotency, Injectable, TenantContext, type JsonValue } from "@agboss/core";
import { hours } from "@agboss/core/units";
import { OrderBookLookupRepository } from "../repositories/order-book-lookup.repository.js";
import { OrderBookRepository, type OrderChange, type OrderRow } from "../repositories/order-book.repository.js";
import type { WalletCharge } from "../payments/payment-operations.js";

/**
 * The shop's bookings, each an `Idempotency.runOnce` (#500) under a business key (#508): the row written once
 * per key, in the effect's transaction, refused for a holder that lost its lease. The same for the
 * right and the wrong versions — what differs between them is how the money moves, not the books.
 */
/** What an effect under a business key says about itself: what it does (its fingerprint), or on purpose nothing. */
export type BookingIdentity<F> =
  | { readonly businessKey: string; readonly fingerprint: JsonValue<F>; readonly withoutFingerprint?: never }
  | { readonly businessKey: string; readonly withoutFingerprint: true; readonly fingerprint?: never };

@Injectable({
  effect: "writes-idempotent",
  reason: "every booking runs inside Idempotency.runOnce under a business key",
  deps: [Idempotency, OrderBookRepository, OrderBookLookupRepository, TenantContext],
})
export class OrderBookService {
  constructor(
    private readonly idempotency: Idempotency,
    private readonly orderBookRepository: OrderBookRepository,
    private readonly orderBookLookupRepository: OrderBookLookupRepository,
    private readonly tenantContext: TenantContext,
  ) {}

  /**
   * Throws `ChargeOwnershipError` unless `chargeId` is the charge the shop booked for this tenant's
   * order. A charge id comes from a caller (an operator's form, a customer's request, a webhook): it
   * moves money only when the shop's own books tie it to the order — never on the caller's word.
   */
  assertOrdersCharge(orderId: string, chargeId: string): void {
    this.orderBookLookupRepository.assertOrdersCharge(this.tenantContext.tenantId, orderId, chargeId);
  }

  /** Books `change` for `orderId` once per `businessKey` (the second call gets the first row). */
  async book(name: string, businessKey: string, orderId: string, change: OrderChange): Promise<OrderRow> {
    // agbossjs/agboss#825: what the booking does is its fingerprint — another change under the key is a conflict
    await this.beforeEffect(name);
    const tenantId = this.tenantContext.tenantId;
    const { result } = await this.idempotency.runOnce({
      name,
      key: businessKey,
      fingerprint: { orderId, change },
      ttl: hours(48),
      execute: () => this.orderBookRepository.book(tenantId, businessKey, orderId, change),
    });
    return result;
  }

  /**
   * Draws on a wallet once per order (PS9): the row's own CHECK refuses a balance below zero, inside
   * the `runOnce` transaction, once per part.
   */
  async drawWallet(charge: WalletCharge): Promise<number> {
    await this.beforeEffect("wallet-draw");
    const { result } = await this.idempotency.runOnce({
      name: "wallet-draw",
      key: `draw:${charge.orderId}`,
      fingerprint: charge,
      ttl: hours(48),
      execute: () => ({ balanceCents: this.orderBookRepository.draw(charge.walletId, charge.amountCents) }),
    });
    return result.balanceCents;
  }

  /** A seam before every effect of the books, for a test double to stop at (a pod's PS2 hold): nothing by default. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the name is for the overrides
  protected beforeEffect(_name: string): Promise<void> {
    return Promise.resolve();
  }

  /** The tenant the current execution runs for: every row it writes or reads is that tenant's. */
  get tenantId(): string {
    return this.tenantContext.tenantId;
  }

  /** The current tenant's order row. */
  order(orderId: string) {
    return this.orderBookLookupRepository.order(this.tenantContext.tenantId, orderId);
  }

  /**
   * Runs `work` once per business key, in the `runOnce` transaction — the key says what the work does
   * (agbossjs/agboss#825): its `fingerprint`, or `withoutFingerprint` on purpose. `work` writes only through
   * the repository's `requireTransaction()`.
   */
  async once<T, F = never>(
    name: string,
    identity: BookingIdentity<F>,
    work: () => (T & JsonValue<T>) | Promise<T & JsonValue<T>>,
  ): Promise<T> {
    await this.beforeEffect(name);
    const { result } =
      identity.withoutFingerprint === true
        ? await this.idempotency.runOnce({ name, key: identity.businessKey, withoutFingerprint: true, ttl: hours(48), execute: work })
        : await this.idempotency.runOnce<T, F>({ name, key: identity.businessKey, fingerprint: identity.fingerprint, ttl: hours(48), execute: work });
    return result;
  }
}
