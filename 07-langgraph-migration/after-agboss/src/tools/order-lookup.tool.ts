import { Tool, type ToolHandler } from "@agboss/core";
import { OrderFactsDto } from "../dto/order-facts.dto.js";
import { OrderLookupDto } from "../dto/order-lookup.dto.js";
import { OrderBookService } from "../services/order-book.service.js";

@Tool({
  name: "order-lookup-tool",
  description: "What is known about an order",
  effect: "read-only",
  input: OrderLookupDto,
  output: OrderFactsDto,
  deps: [OrderBookService],
})
export class OrderLookupTool implements ToolHandler<OrderLookupDto, OrderFactsDto> {
  constructor(private readonly orderBookService: OrderBookService) {}

  async execute({ orderId }: OrderLookupDto): Promise<OrderFactsDto> {
    return { facts: await this.orderBookService.factsOf(orderId) };
  }
}
