import { ExecutionContext, Tool, type ToolHandler } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { OrderDetailsDto } from "../dto/order-details.dto.js";
import { OrderLookupInputDto } from "../dto/order-lookup-input.dto.js";
import { RefundRefusedError } from "../errors/refund-refused.error.js";
import { OrderBookService } from "../services/order-book.service.js";

@Tool({
  name: "lookup-order-tool",
  description: "Looks up an order by orderId and verifies customer email.",
  effect: "read-only",
  input: OrderLookupInputDto,
  output: OrderDetailsDto,
  timeout: seconds(10),
  deps: [ExecutionContext, OrderBookService],
})
export class LookupOrderTool implements ToolHandler<OrderLookupInputDto, OrderDetailsDto> {
  constructor(
    private readonly executionContext: ExecutionContext,
    private readonly orderBookService: OrderBookService,
  ) {}

  execute(input: OrderLookupInputDto): Promise<OrderDetailsDto> {
    const order = this.orderBookService.findById(input.orderId);
    if (order === undefined) {
      throw new Error(`Order ${input.orderId} not found`);
    }
    if (order.tenantId !== this.executionContext.tenant.tenantId) {
      throw new RefundRefusedError("other-tenant", input.orderId);
    }
    this.orderBookService.recordLookup(
      order,
      input.customerEmail,
      this.executionContext.step.idempotencyKey,
    );
    return Promise.resolve({
      orderId: order.orderId,
      tenantId: order.tenantId,
      customerEmail: order.customerEmail,
      item: order.item,
      amountUsd: order.amountUsd,
      daysSincePurchase: order.daysSincePurchase,
      eligibleByWindow: order.daysSincePurchase <= 30,
    });
  }
}
