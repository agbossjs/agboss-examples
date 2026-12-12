import { Action, type ActionHandler, type InputOf, type OutputOf } from "@agboss/core";
import { CaptureRequestDto } from "../dto/capture-request.dto.js";
import { MovementDto } from "../dto/movement.dto.js";
import { GatewayPayments } from "../gateway-payments.js";
import { PaymentBooksService } from "../services/payment-books.service.js";

/** Captures one shipment of an authorization. */
@Action({
  name: "capture-shipment-action",
  description: "Captures one shipment of the order's authorization",
  effect: "at-least-once",
  reason: "idempotency is enforced inside GatewayPayments.sendOnce",
  input: { capture: CaptureRequestDto },
  output: MovementDto,
  deps: [GatewayPayments, PaymentBooksService],
})
export class CaptureShipmentAction implements ActionHandler<CaptureShipmentAction> {
  constructor(
    private readonly gatewayPayments: GatewayPayments,
    private readonly paymentBooksService: PaymentBooksService,
  ) {}

  async execute(input: InputOf<CaptureShipmentAction>): Promise<OutputOf<CaptureShipmentAction>> {
    const capture = input.capture;
    this.paymentBooksService.assertOrdersPayment(capture.orderId, capture.paymentId);
    return this.gatewayPayments.capture(capture);
  }
}
