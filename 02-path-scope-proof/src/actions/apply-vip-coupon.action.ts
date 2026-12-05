import { Action, type ActionHandler, type InputOf, type OutputOf } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { CheckoutRequestDto } from "../dto/checkout-request.dto.js";
import { CouponDiscountDto } from "../dto/coupon-discount.dto.js";

@Action({
  name: "apply-vip-coupon-fixed-action",
  description: "Computes 20% VIP promotional coupon discount",
  effect: "read-only",
  timeout: seconds(5),
  input: { request: CheckoutRequestDto },
  output: CouponDiscountDto,
})
export class ApplyVipCouponAction implements ActionHandler<ApplyVipCouponAction> {
  async execute(input: InputOf<ApplyVipCouponAction>): Promise<OutputOf<ApplyVipCouponAction>> {
    return Object.assign(new CouponDiscountDto(), {
      code: "VIP20",
      discountCents: Math.round(input.request.subtotalCents * 0.2),
    });
  }
}
