import { testUnit } from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it } from "vitest";
import { ApplyVipCouponAction } from "../../src/actions/apply-vip-coupon.action.js";
import { BuildReceiptAction } from "../../src/actions/build-receipt.action.js";
import { CalculateInitialShippingAction } from "../../src/actions/calculate-initial-shipping.action.js";
import { CapturePaymentAction } from "../../src/actions/capture-payment.action.js";
import { ComputeLoyaltyAdjustmentAction } from "../../src/actions/compute-loyalty-adjustment.action.js";
import { ComputeTaxBranchBAction } from "../../src/actions/compute-tax-branch-b.action.js";
import { ComputeTaxAction } from "../../src/actions/compute-tax.action.js";
import { FormatDeclinedReceiptAction } from "../../src/actions/format-declined-receipt.action.js";
import { InitialQuoteAction } from "../../src/actions/initial-quote.action.js";
import { MutateDestinationAction } from "../../src/actions/mutate-destination.action.js";
import { PaymentCaptureError } from "../../src/actions/payment-capture.error.js";
import { RecomputeShippingAction } from "../../src/actions/recompute-shipping.action.js";
import { ReconcileInvoiceAction } from "../../src/actions/reconcile-invoice.action.js";
import { ReleaseSeatCompensationAction } from "../../src/actions/release-seat-compensation.action.js";
import { RenderInvoiceAction } from "../../src/actions/render-invoice.action.js";
import { RenderStandardInvoiceAction } from "../../src/actions/render-standard-invoice.action.js";
import { ReserveSeatAction } from "../../src/actions/reserve-seat.action.js";
import { SuiteAppBudget } from "../../src/budgets/suite-app.budget.js";
import { SuiteExecBudget } from "../../src/budgets/suite-exec.budget.js";
import { SuiteTenantBudget } from "../../src/budgets/suite-tenant.budget.js";


describe("Invoice, Shipping, Reconciliation & Saga Actions (@Action)", () => {
  it("computes 20% VIP discount and renders VIP & standard invoices", async () => {
    const runVipCoupon = testUnit(ApplyVipCouponAction);
    const { output: coupon } = await runVipCoupon({
      request: {
        orderId: "ORD-10",
        tier: "vip",
        subtotalCents: 10_000,
      },
    });
    expect(coupon).toEqual({ code: "VIP20", discountCents: 2_000 });

    const runVipInvoice = testUnit(RenderInvoiceAction);
    const { output: vipInv } = await runVipInvoice({
      request: {
        orderId: "ORD-10",
        tier: "vip",
        subtotalCents: 10_000,
      },
      coupon: coupon,
    });
    expect(vipInv).toEqual({
      orderId: "ORD-10",
      finalTotalCents: 8_000,
      invoiceText: "Order ORD-10 (VIP20): $80.00",
    });

    const runStdInvoice = testUnit(RenderStandardInvoiceAction);
    const { output: stdInv } = await runStdInvoice({
      request: {
        orderId: "ORD-11",
        tier: "standard",
        subtotalCents: 10_000,
      },
    });
    expect(stdInv).toEqual({
      orderId: "ORD-11",
      finalTotalCents: 10_000,
      invoiceText: "Order ORD-11 (NO-COUPON): $100.00",
    });
  });

  it("computes shipping, builds fresh receipt, reconciles parallel branches, and reserves/releases seats", async () => {
    const runShipping = testUnit(CalculateInitialShippingAction);
    const { output: deShipping } = await runShipping({
      draft: {
        orderId: "ORD-20",
        subtotalCents: 10_000,
        destinationCountry: "DE",
        requestedCountryChange: "",
      },
    });
    expect(deShipping).toEqual({ shippingCents: 4_500, quotedForCountry: "DE" });

    const runReceipt = testUnit(BuildReceiptAction);
    const { output: receipt } = await runReceipt({
      draft: {
        orderId: "ORD-20",
        subtotalCents: 10_000,
        destinationCountry: "DE",
        requestedCountryChange: "",
      },
      shipping: deShipping,
      tax: { taxCents: 1_900 },
    });
    expect(receipt).toEqual({
      grandTotalCents: 16_400,
      summary: "Order ORD-20 [dest=DE, shipFor=DE]: $164.00",
    });

    const runReconcile = testUnit(ReconcileInvoiceAction);
    const { output: reconciled } = await runReconcile({
      quote: { totalCents: 10_000, source: "initial-quote" },
      loyalty: { discountCents: 2_000 },
      tax: { taxCents: 1_000 },
    });
    expect(reconciled).toEqual({
      grandTotalCents: 8_800,
      pricingSource: "initial-quote+reconciled-after-join",
    });

    const runReserve = testUnit(ReserveSeatAction);
    const { output: reservation } = await runReserve({
      booking: {
        bookingId: "BK-500",
        amountCents: 40_000,
      },
    });
    expect(reservation).toEqual({ reservationCode: "RES-BK-500" });

    const runRelease = testUnit(ReleaseSeatCompensationAction);
    const releaseRes = await runRelease({
      reservation: reservation,
    });
    expect(releaseRes.output).toBeUndefined();
  });

  it("covers destination mutation, recompute shipping, tax, parallel quote/loyalty/tax, payment capture, declined receipt, and budgets", async () => {
    const { output: mutated } = await testUnit(MutateDestinationAction)({
      draft: {
        orderId: "ORD-30",
        subtotalCents: 10_000,
        destinationCountry: "US",
        requestedCountryChange: "DE",
      },
    });
    expect(mutated.destinationCountry).toBe("DE");
    expect(mutated.requestedCountryChange).toBe("");

    const { output: recomputed } = await testUnit(RecomputeShippingAction)({ draft: mutated });
    expect(recomputed).toEqual({ shippingCents: 4_500, quotedForCountry: "DE" });

    const { output: deTax } = await testUnit(ComputeTaxAction)({ draft: mutated });
    expect(deTax).toEqual({ taxCents: 1_900 });

    const { output: quote } = await testUnit(InitialQuoteAction)({
      cart: { cartId: "C-1", baseCents: 10_000 },
    });
    expect(quote).toEqual({ totalCents: 10_000, source: "initial-quote" });

    const { output: loyalty } = await testUnit(ComputeLoyaltyAdjustmentAction)({ quote });
    expect(loyalty).toEqual({ discountCents: 2_000 });

    const { output: branchTax } = await testUnit(ComputeTaxBranchBAction)({ quote });
    expect(branchTax).toEqual({ taxCents: 1_000 });

    const runCapture = testUnit(CapturePaymentAction);
    const { output: captured } = await runCapture({
      booking: { bookingId: "BK-1", amountCents: 20_000 },
      reservation: { reservationCode: "RES-BK-1" },
    });
    expect(captured).toEqual({ transactionId: "TX-RES-BK-1", status: "CAPTURED" });

    await expect(
      runCapture({
        booking: { bookingId: "BK-2", amountCents: 80_000 },
        reservation: { reservationCode: "RES-BK-2" },
      }),
    ).rejects.toThrow(PaymentCaptureError);

    const { output: declined } = await testUnit(FormatDeclinedReceiptAction)({
      reservation: { reservationCode: "RES-BK-2" },
    });
    expect(declined).toEqual({
      transactionId: "COMPENSATED-RES-BK-2",
      status: "COMPENSATED_AND_DECLINED",
    });

    expect(new SuiteAppBudget().maxSpend()).toBeGreaterThan(usd(0));
    expect(new SuiteTenantBudget().maxSpend()).toBeGreaterThan(usd(0));
    expect(new SuiteExecBudget().maxSpend()).toBeGreaterThan(usd(0));
  });
});
