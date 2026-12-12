import { IdempotencyError, Injectable } from "@agboss/core";
import { SqliteConnection } from "@agboss/core/stores";
import { testUnit } from "@agboss/core/testing";
import { describe, expect, it, vi } from "vitest";
import { ApplyGatewayEventAction } from "../../src/actions/apply-gateway-event.action.js";
import { CancelOrderAction } from "../../src/actions/cancel-order.action.js";
import { CaptureShipmentAction } from "../../src/actions/capture-shipment.action.js";
import { ChargeOrderAction } from "../../src/actions/charge-order.action.js";
import { RefundOrderAction } from "../../src/actions/refund-order.action.js";
import { RefundPaymentAction } from "../../src/actions/refund-payment.action.js";
import { RefuseSplitAction } from "../../src/actions/refuse-split.action.js";
import { ReleaseStockAction } from "../../src/actions/release-stock.action.js";
import { ReserveStockAction } from "../../src/actions/reserve-stock.action.js";
import { SettleAuthorizationAction } from "../../src/actions/settle-authorization.action.js";
import { ShipOrderAction } from "../../src/actions/ship-order.action.js";
import { SummarizeSplitAction } from "../../src/actions/summarize-split.action.js";
import { WalletChargeAction } from "../../src/actions/wallet-charge.action.js";
import { CarrierRefusedError } from "../../src/errors/carrier-refused.error.js";
import { PaymentDeclinedError, PaymentOperations } from "../../src/payments/payment-operations.js";
import { OrderBookLookupRepository } from "../../src/repositories/order-book-lookup.repository.js";
import { OrderBookRepository, type OrderRow } from "../../src/repositories/order-book.repository.js";
import { ChargeOwnershipError } from "../../src/errors/charge-ownership.error.js";
import { OrderBookService } from "../../src/services/order-book.service.js";
import type { StubCharge, StubMovement } from "../../src/stub/stub-gateway.types.js";

const OK_CHARGE: StubCharge = {
  chargeId: "ch-1",
  amountCents: 2_500,
  capturedCents: 2_500,
  refundedCents: 0,
  reference: "ord-1",
  status: "succeeded",
};

const OK_MOVEMENT: StubMovement = {
  id: "mv-1",
  chargeId: "ch-1",
  amountCents: 2_500,
  status: "succeeded",
};

const ORDER_ROW: OrderRow = {
  tenantId: "default",
  orderId: "ord-1",
  status: "paid",
  chargeId: "ch-1",
  heldCents: 2_500,
};

let declineNext = false;
let conflictVoid = false;
let wrongCharge = false;

@Injectable()
class FakePaymentOperations extends PaymentOperations {
  override charge = vi.fn(() =>
    Promise.resolve(declineNext ? { ...OK_CHARGE, status: "declined" as const } : OK_CHARGE),
  );
  override chargeWallet = vi.fn(() => Promise.resolve(OK_CHARGE));
  override capture = vi.fn(() => Promise.resolve(OK_MOVEMENT));
  override settle = vi.fn(() => Promise.resolve(OK_MOVEMENT));
  override void = vi.fn(() =>
    conflictVoid
      ? Promise.reject(
          new IdempotencyError.KeyConflict({
            message: "already settled",
            effect: "disposition",
          }),
        )
      : Promise.resolve({ ...OK_MOVEMENT, amountCents: 0 }),
  );
  override refund = vi.fn(() => Promise.resolve(OK_MOVEMENT));
  override applyEvent = vi.fn(() =>
    Promise.resolve({ orderId: "ord-1", status: "paid", heldCents: 2_500 }),
  );
}

@Injectable({
  effect: "writes-idempotent",
  reason: "unit test double",
})
class FakeOrderBookService extends OrderBookService {
  constructor() {
    super(undefined as never, undefined as never, undefined as never, undefined as never);
  }
  override get tenantId(): string {
    return "default";
  }
  override assertOrdersCharge(orderId: string): void {
    if (wrongCharge) throw new ChargeOwnershipError(orderId);
  }
  override book = vi.fn(() => Promise.resolve(ORDER_ROW));
  override once<T>(_name: string, _identity: unknown, work: () => T | Promise<T>): Promise<T> {
    return Promise.resolve(work());
  }
}

@Injectable({ effect: "writes-db" })
class FakeOrderBookRepository extends OrderBookRepository {
  constructor() {
    super({ ensureSchema: () => undefined } as unknown as SqliteConnection);
  }
  override book = vi.fn(() => ORDER_ROW);
  override bookState = vi.fn(() => ORDER_ROW);
}

@Injectable({ effect: "reads" })
class FakeOrderBookLookupRepository extends OrderBookLookupRepository {
  constructor() {
    super({ ensureSchema: () => undefined } as unknown as SqliteConnection);
  }
  override assertOrdersCharge(_tenantId: string, orderId: string): void {
    if (wrongCharge) throw new ChargeOwnershipError(orderId);
  }
}

const SERVICES = [
  FakePaymentOperations,
  FakeOrderBookService,
  FakeOrderBookRepository,
  FakeOrderBookLookupRepository,
];

describe("11-safe-payments — Action unit tests", () => {
  it("ReserveStockAction, ReleaseStockAction, ShipOrderAction, RefuseSplitAction, and SummarizeSplitAction handle positive and failure paths", async () => {
    const order = {
      orderId: "ord-1",
      amountCents: 2_500,
      paymentMethod: "card_ok",
      capture: true,
      failShipping: false,
      restockingFeeCents: 0,
    };
    const reserved = await testUnit(ReserveStockAction)({ order });
    expect(reserved.output).toEqual({ reservationId: "reservation-ord-1" });

    const released = await testUnit(ReleaseStockAction)({ reservation: reserved.output });
    expect(released.output).toBeUndefined();

    const shipped = await testUnit(ShipOrderAction)({
      order,
      reservation: reserved.output,
      payment: {
        orderId: "ord-1",
        chargeId: "ch-1",
        amountCents: 2_500,
        refundableCents: 2_500,
        status: "succeeded",
      },
    });
    expect(shipped.output.trackingNumber).toContain("ch-1");

    await expect(
      testUnit(ShipOrderAction)({
        order: { ...order, failShipping: true },
        reservation: reserved.output,
        payment: {
          orderId: "ord-1",
          chargeId: "ch-1",
          amountCents: 2_500,
          refundableCents: 2_500,
          status: "succeeded",
        },
      }),
    ).rejects.toThrow(CarrierRefusedError);

    const refused = await testUnit(RefuseSplitAction)({
      draws: [{ walletId: "w-1", orderId: "ord-a", amountCents: 7_000 }],
    });
    expect(refused.output).toEqual({ parts: 1, totalCents: 0 });

    const summarized = await testUnit(SummarizeSplitAction)({
      payments: [
        { orderId: "a", chargeId: "c1", amountCents: 1_000, refundableCents: 1_000, status: "paid" },
        { orderId: "b", chargeId: "c2", amountCents: 1_500, refundableCents: 1_500, status: "paid" },
      ],
    });
    expect(summarized.output).toEqual({ parts: 2, totalCents: 2_500 });
  });

  it("ChargeOrderAction, WalletChargeAction, CaptureShipmentAction, SettleAuthorizationAction, RefundPaymentAction, RefundOrderAction, CancelOrderAction, and ApplyGatewayEventAction enforce ownership and outcomes", async () => {
    declineNext = false;
    conflictVoid = false;
    wrongCharge = false;

    const order = {
      orderId: "ord-1",
      amountCents: 2_500,
      paymentMethod: "card_ok",
      capture: true,
      failShipping: false,
      restockingFeeCents: 500,
    };
    const chargeRun = testUnit(ChargeOrderAction, { services: SERVICES });
    const charged = await chargeRun({ order });
    expect(charged.output).toMatchObject({ chargeId: "ch-1", refundableCents: 2_000 });

    declineNext = true;
    await expect(chargeRun({ order })).rejects.toThrow(PaymentDeclinedError);
    declineNext = false;

    const wallet = await testUnit(WalletChargeAction, { services: SERVICES })({
      draw: { walletId: "w-1", orderId: "ord-1", amountCents: 2_500 },
    });
    expect(wallet.output.chargeId).toBe("ch-1");

    const captured = await testUnit(CaptureShipmentAction, { services: SERVICES })({
      capture: { orderId: "ord-1", chargeId: "ch-1", shipment: 1, amountCents: 1_000 },
    });
    expect(captured.output.kind).toBe("capture");

    const settled = await testUnit(SettleAuthorizationAction, { services: SERVICES })({
      disposition: { orderId: "ord-1", chargeId: "ch-1", amountCents: 2_500 },
    });
    expect(settled.output.kind).toBe("capture");

    const refunded = await testUnit(RefundPaymentAction, { services: SERVICES })({
      refund: { orderId: "ord-1", chargeId: "ch-1", amountCents: 500, refundNumber: 1, path: "operator" },
    });
    expect(refunded.output.kind).toBe("refund");

    const undoRun = testUnit(RefundOrderAction, { services: SERVICES });
    await expect(undoRun({ payment: charged.output })).resolves.toBeDefined();

    const cancelRun = testUnit(CancelOrderAction, { services: SERVICES });
    expect(
      (await cancelRun({ disposition: { orderId: "ord-1", chargeId: "ch-1", amountCents: 2_500 } }))
        .output.kind,
    ).toBe("void");
    conflictVoid = true;
    expect(
      (await cancelRun({ disposition: { orderId: "ord-1", chargeId: "ch-1", amountCents: 2_500 } }))
        .output.kind,
    ).toBe("refund");
    conflictVoid = false;

    const applied = await testUnit(ApplyGatewayEventAction, { services: SERVICES })({
      event: {
        eventId: "ev-1",
        type: "charge.succeeded",
        chargeId: "ch-1",
        reference: "ord-1",
        created: 1_000,
      },
    });
    expect(applied.output).toEqual({ orderId: "ord-1", status: "paid", heldCents: 2_500 });

    wrongCharge = true;
    await expect(undoRun({ payment: charged.output })).rejects.toThrow(ChargeOwnershipError);
    wrongCharge = false;
  });
});
