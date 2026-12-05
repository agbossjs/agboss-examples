import { Action, type ActionHandler, type InputOf, type OutputOf } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { OrderDraftDto } from "../dto/order-draft.dto.js";
import { ShippingQuoteDto } from "../dto/shipping-quote.dto.js";

@Action({
  name: "calculate-initial-shipping-fixed-action",
  description: "Calculates shipping quote from the initial OrderDraftDto",
  effect: "read-only",
  timeout: seconds(5),
  input: { draft: OrderDraftDto },
  output: ShippingQuoteDto,
})
export class CalculateInitialShippingAction
  implements ActionHandler<CalculateInitialShippingAction>
{
  async execute(
    input: InputOf<CalculateInitialShippingAction>,
  ): Promise<OutputOf<CalculateInitialShippingAction>> {
    const country = input.draft.destinationCountry;
    return Object.assign(new ShippingQuoteDto(), {
      shippingCents: country === "US" ? 1_500 : 4_500,
      quotedForCountry: country,
    });
  }
}
