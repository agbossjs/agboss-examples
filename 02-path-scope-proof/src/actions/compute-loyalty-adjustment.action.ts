import { Action, type ActionHandler, type InputOf, type OutputOf } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { LoyaltyAdjustmentDto } from "../dto/loyalty-adjustment.dto.js";
import { PricingQuoteDto } from "../dto/pricing-quote.dto.js";

@Action({
  name: "compute-loyalty-adjustment-action",
  description: "Parallel Branch A: computes isolated LoyaltyAdjustmentDto without overwriting PricingQuoteDto",
  effect: "read-only",
  timeout: seconds(5),
  input: { quote: PricingQuoteDto },
  output: LoyaltyAdjustmentDto,
})
export class ComputeLoyaltyAdjustmentAction
  implements ActionHandler<ComputeLoyaltyAdjustmentAction>
{
  async execute(
    input: InputOf<ComputeLoyaltyAdjustmentAction>,
  ): Promise<OutputOf<ComputeLoyaltyAdjustmentAction>> {
    return Object.assign(new LoyaltyAdjustmentDto(), {
      discountCents: Math.round(input.quote.totalCents * 0.2),
    });
  }
}
