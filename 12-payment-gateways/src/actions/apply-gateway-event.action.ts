import {
  Action,
  Idempotency,
  TenantContext,
  type ActionHandler,
  type InputOf,
  type OutputOf,
} from "@agboss/core";
import { hours } from "@agboss/core/units";
import { MovementDto } from "../dto/movement.dto.js";
import { GatewayEventDto } from "../dto/gateway-event.dto.js";
import { BooksLookupRepository } from "../repositories/books-lookup.repository.js";
import { BooksRepository } from "../repositories/books.repository.js";

/** Applies one gateway event once: an idempotent write under the gateway's own event id. */
@Action({
  name: "apply-gateway-event-action",
  description: "Applies a gateway event to the shop's books, once per event",
  effect: "idempotent",
  input: { event: GatewayEventDto },
  output: MovementDto,
  deps: [Idempotency, BooksRepository, BooksLookupRepository, TenantContext],
})
export class ApplyGatewayEventAction implements ActionHandler<ApplyGatewayEventAction> {
  constructor(
    private readonly idempotency: Idempotency,
    private readonly booksRepository: BooksRepository,
    private readonly booksLookupRepository: BooksLookupRepository,
    private readonly tenantContext: TenantContext,
  ) {}

  async execute(input: InputOf<ApplyGatewayEventAction>): Promise<OutputOf<ApplyGatewayEventAction>> {
    const { event } = input;
    const { tenantId } = this.tenantContext;
    // verified for this tenant: an event about another tenant's (or another order's) payment applies nothing
    this.booksLookupRepository.assertOrdersPayment(tenantId, event.orderId, event.paymentId);
    // agbossjs/agboss#825: the event is the work — the same id with another payload is a conflict, never a replay
    const { eventCode, paymentId, orderId, amountCents } = event;
    const { status } = await this.idempotency.runOnce({
      name: "apply-event",
      key: `event:${event.eventId}`,
      fingerprint: { eventCode, paymentId, orderId, amountCents },
      ttl: hours(48),
      execute: () => this.booksRepository.apply(tenantId, event),
    });
    return { movementId: event.eventId, status };
  }
}
