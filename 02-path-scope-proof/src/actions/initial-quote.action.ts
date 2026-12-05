import { Action, type ActionHandler, type InputOf, type OutputOf } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { CartRequestDto } from "../dto/cart-request.dto.js";
import { PricingQuoteDto } from "../dto/pricing-quote.dto.js";

@Action({
  name: "initial-quote-fixed-action",
  description: "Produces the initial pricing quote before parallel branches",
  effect: "read-only",
  timeout: seconds(5),
  input: { cart: CartRequestDto },
  output: PricingQuoteDto,
})
export class InitialQuoteAction implements ActionHandler<InitialQuoteAction> {
  async execute(input: InputOf<InitialQuoteAction>): Promise<OutputOf<InitialQuoteAction>> {
    return Object.assign(new PricingQuoteDto(), {
      totalCents: input.cart.baseCents,
      source: "initial-quote",
    });
  }
}
