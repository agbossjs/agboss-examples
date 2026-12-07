/** A refund, capture, settle or cancel named a charge that is not the order's: refused, nothing sent. */
export class ChargeOwnershipError extends Error {
  static readonly code = "payments.not-the-orders-charge";

  constructor(readonly orderId: string) {
    super(`the charge named is not order ${orderId}'s: nothing was moved`);
    this.name = "ChargeOwnershipError";
  }
}
