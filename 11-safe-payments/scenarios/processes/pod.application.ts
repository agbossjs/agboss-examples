import { Application, Idempotency, Injectable, TenantContext } from "@agboss/core";
import { hours } from "@agboss/core/units";
import { OrderBookLookupRepository } from "../../src/repositories/order-book-lookup.repository.js";
import { OrderBookRepository } from "../../src/repositories/order-book.repository.js";
import { OrderBookService } from "../../src/services/order-book.service.js";
import { ApprovalInboxChannel } from "../../src/channels/approval-inbox.channel.js";
import { AwaitedOutcomeChannel } from "../../src/channels/awaited-outcome.channel.js";
import { OpenRouterModelProvider } from "../../src/model-providers/openrouter.model-provider.js";
import { RightPaymentOperations } from "../../src/payments/right-payment-operations.js";
import { SAFE_PAYMENTS_BUDGETS } from "../../src/safe-payments.application.js";
import { OnCallLogService } from "../../src/services/on-call-log.service.js";
import { SafePaymentsDatabaseStorage } from "../../src/storages/safe-payments.database-storage.js";
import { CheckoutWorkflow } from "../../src/workflows/checkout/checkout.workflow.js";
import { PodClock } from "./pod-clock.js";

/**
 * The shop's bookings of a pod, with one seam: before the booking `POD_HOLD_EFFECT` names, the pod
 * tells its driver and waits, forever: the driver `SIGKILL`s it there (PS2: the charge answered,
 * its booking, the step's end, never written).
 */
@Injectable({
  effect: "writes-idempotent",
  reason: "delegates bookings to OrderBookService inside Idempotency.runOnce",
  deps: [Idempotency, OrderBookRepository, OrderBookLookupRepository, TenantContext],
})
export class PodOrderBookService extends OrderBookService {
  protected override async beforeEffect(name: string): Promise<void> {
    if (name === process.env.POD_HOLD_EFFECT) {
      process.send?.({ at: `effect:${name}` });
      await new Promise<never>(() => undefined);
    }
  }
}

/** The application as one pod runs it: the checkout on the same stores, the pod's fenced effects and faster clock. */
@Application({
  name: "safe-payments-application",
  version: "1.0.0",
  storage: SafePaymentsDatabaseStorage,
  modelProvider: OpenRouterModelProvider,
  defaults: {
    models: { maxTokens: 2048 },
    actions: { timeout: hours(24) },
  },
  channels: [ApprovalInboxChannel, AwaitedOutcomeChannel],
  workflows: [CheckoutWorkflow],
  budgets: SAFE_PAYMENTS_BUDGETS,
  providers: [PodClock, OpenRouterModelProvider, RightPaymentOperations, OnCallLogService, PodOrderBookService],
})
export class PodApplication {}

// its workflow, for `agboss check --application` on this file (the types it writes are the same)
export { CheckoutWorkflow };
