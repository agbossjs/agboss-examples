import {
  Action,
  ExecutionContext,
  Idempotency,
  type ActionHandler,
  type InputOf,
} from "@agboss/core";
import { hours } from "@agboss/core/units";
import { PaymentCaptureDto } from "../dto/payment-capture.dto.js";
import { FakePaymentService } from "../services/fake-payment.service.js";

@Action({
  name: "refund-payment-compensation-action",
  description: "Voids or refunds the captured payment during saga rollback",
  effect: "idempotent",
  input: { payment: PaymentCaptureDto },
  deps: [FakePaymentService, ExecutionContext, Idempotency],
})
export class RefundPaymentCompensationAction
  implements ActionHandler<RefundPaymentCompensationAction>
{
  constructor(
    private readonly payments: FakePaymentService,
    private readonly executionContext: ExecutionContext,
    private readonly idempotency: Idempotency,
  ) {}

  async execute(
    input: InputOf<RefundPaymentCompensationAction>,
  ): Promise<void> {
    await this.idempotency.runOnce({
      name: "refund-payment-compensation",
      ttl: hours(24),
      key: this.executionContext.step.idempotencyKey,
      withoutFingerprint: true,
      execute: () => {
        this.payments.voidOrRefund({
          paymentTransactionId: input.payment.paymentTransactionId,
          idempotencyKey: this.executionContext.step.idempotencyKey,
        });
        return { voided: input.payment.paymentTransactionId };
      },
    });
  }
}
