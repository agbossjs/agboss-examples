import { Action, type ActionHandler, Application, Budget, BudgetPeriod, BudgetScope, type BudgetHandler, DecidedBy, type InputOf, type OutputOf, type Route, Router, type RouterHandler, Workflow, WorkflowFinish, WorkflowStart, route, onStart, onAction, toAction, Ttl } from "@agboss/core";
import { Integer, Text } from "@agboss/core/dto";
import { seconds, usd, type Usd } from "@agboss/core/units";

export class CheckoutRequestDto {
  @Text({ prompt: "Order identifier" })
  orderId!: string;

  @Text({ prompt: "Customer tier (vip or standard)" })
  tier!: string;

  @Integer({ prompt: "Subtotal in cents" })
  subtotalCents!: number;
}

export class CouponDiscountDto {
  @Text({ prompt: "Coupon code" })
  code!: string;

  @Integer({ prompt: "Discount amount in cents" })
  discountCents!: number;
}

export class InvoiceSummaryDto {
  @Text({ prompt: "Order identifier" })
  orderId!: string;

  @Integer({ prompt: "Final payable total in cents" })
  finalTotalCents!: number;

  @Text({ prompt: "Formatted invoice line" })
  invoiceText!: string;
}

@Action({
  name: "apply-vip-coupon-action",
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

@Action({
  name: "render-invoice-action",
  description: "Renders final invoice assuming CouponDiscountDto was produced on every path",
  effect: "read-only",
  timeout: seconds(5),
  input: {
    request: CheckoutRequestDto,
    coupon: CouponDiscountDto,
  },
  output: InvoiceSummaryDto,
})
export class RenderInvoiceAction implements ActionHandler<RenderInvoiceAction> {
  async execute(input: InputOf<RenderInvoiceAction>): Promise<OutputOf<RenderInvoiceAction>> {
    const finalTotalCents =
      input.request.subtotalCents - input.coupon.discountCents;
    return Object.assign(new InvoiceSummaryDto(), {
      orderId: input.request.orderId,
      finalTotalCents,
      invoiceText: `Order ${input.request.orderId} (${input.coupon.code}): $${(
        finalTotalCents / 100
      ).toFixed(2)}`,
    });
  }
}

@Router({
  name: "tier-broken-router",
  description: "Routes VIP customers to coupon calculation and standard customers straight to invoice",
  decidedBy: DecidedBy.Code,
  input: { request: CheckoutRequestDto },
  routes: [ApplyVipCouponAction, RenderInvoiceAction],
})
export class TierBrokenRouter implements RouterHandler<TierBrokenRouter> {
  route(input: InputOf<TierBrokenRouter>): Route<TierBrokenRouter> {
    return input.request.tier === "vip"
      ? ApplyVipCouponAction
      : RenderInvoiceAction;
  }
}

@WorkflowStart({
  name: "missing-input-broken-workflow-start",
  description: "Starts broken missing-input workflow",
  input: CheckoutRequestDto,
})
export class MissingInputBrokenStart {}

@WorkflowFinish({
  name: "missing-input-broken-workflow-finish",
  description: "Finishes broken missing-input workflow",
  output: InvoiceSummaryDto,
})
export class MissingInputBrokenFinish {}

@Workflow({
  name: "missing-input-broken-workflow",
  version: "0.1.0",
  historyTtl: Ttl.Forever,
  flow: [
    onStart(MissingInputBrokenStart)
      .toRouter(TierBrokenRouter)
      .onRoute(toAction(ApplyVipCouponAction)
          .toAction(RenderInvoiceAction))
      .onRoute(toAction(RenderInvoiceAction)),
    onAction(RenderInvoiceAction)
      .toFinish(MissingInputBrokenFinish),
  ],
})
export class MissingInputBrokenWorkflow {}

@Budget({
  name: "case01-broken-app-budget",
  scope: BudgetScope.Application,
  period: BudgetPeriod.Day,
})
export class Case01BrokenAppBudget implements BudgetHandler {
  maxSpend(): Usd {
    return usd(100);
  }
}

@Budget({
  name: "case01-broken-tenant-budget",
  scope: BudgetScope.Tenant,
  period: BudgetPeriod.Day,
})
export class Case01BrokenTenantBudget implements BudgetHandler {
  maxSpend(): Usd {
    return usd(20);
  }
}

@Budget({
  name: "case01-broken-exec-budget",
  scope: BudgetScope.Execution,
})
export class Case01BrokenExecBudget implements BudgetHandler {
  maxSpend(): Usd {
    return usd(5);
  }
}

@Application({
  name: "case-01-missing-input-broken-application",
  version: "0.1.0",
  workflows: [MissingInputBrokenWorkflow],
  budgets: [Case01BrokenAppBudget, Case01BrokenTenantBudget, Case01BrokenExecBudget],
  defaults: { actions: { timeout: seconds(5) } },
})
export class MissingInputBrokenApplication {}
