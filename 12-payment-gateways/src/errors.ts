/** The carrier refused the order: the charge's undo refunds it. */
export class CarrierRefusedError extends Error {
  static readonly code = "shipping.carrier-refused";

  constructor(readonly orderId: string) {
    super(`the carrier refused order ${orderId}`);
    this.name = "CarrierRefusedError";
  }
}

/** A refund or a capture named a payment that is not the order's: refused before anything is sent. */
export class PaymentOwnershipError extends Error {
  static readonly code = "payments.not-the-orders-payment";

  constructor(readonly orderId: string) {
    super(`the payment named is not order ${orderId}'s: nothing was refunded or captured`);
    this.name = "PaymentOwnershipError";
  }
}
