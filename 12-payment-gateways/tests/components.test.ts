import { DatabaseSync } from "node:sqlite";
import { IdempotencyError, Injectable } from "@agboss/core";
import { SqliteConnection } from "@agboss/core/stores";
import { testService, testUnit } from "@agboss/core/testing";
import { usd } from "@agboss/core/units";
import { describe, expect, it, vi } from "vitest";
import { ApplyGatewayEventAction } from "../src/actions/apply-gateway-event.action.js";
import { CaptureShipmentAction } from "../src/actions/capture-shipment.action.js";
import { ChargeOrderAction } from "../src/actions/charge-order.action.js";
import { RefundOrderAction } from "../src/actions/refund-order.action.js";
import { RefundPaymentAction } from "../src/actions/refund-payment.action.js";
import { ShipOrderAction } from "../src/actions/ship-order.action.js";
import { GatewaysApplicationDailyBudget } from "../src/budgets/application-daily.budget.js";
import { GatewaysExecutionBudget } from "../src/budgets/execution.budget.js";
import { GatewaysTenantDailyBudget } from "../src/budgets/tenant-daily.budget.js";
import { CarrierRefusedError, PaymentOwnershipError } from "../src/errors.js";
import { GatewayPayments } from "../src/gateway-payments.js";
import { BooksLookupRepository } from "../src/repositories/books-lookup.repository.js";
import { BooksRepository } from "../src/repositories/books.repository.js";
import { PaymentBooksService } from "../src/services/payment-books.service.js";

function memorySqliteConnection(): SqliteConnection {
  const database = new DatabaseSync(":memory:");
  return {
    database,
    ensureSchema(_name: string, ddl: string): void {
      database.exec(ddl);
    },
    requireTransaction(): DatabaseSync {
      return database;
    },
  } as unknown as SqliteConnection;
}

let declineCharge = false;
let wrongOwner = false;
const chargeCalls: string[] = [];
const refundCalls: { orderId: string; paymentId: string; amountCents: number; refundNumber: number }[] = [];
const captureCalls: { orderId: string; paymentId: string; shipment: number; amountCents: number }[] = [];
const bookedCalls: [string, string][] = [];
let appliedEventsCount = 0;

@Injectable()
class FakeGatewayPayments extends GatewayPayments {
  override charge(order: { orderId: string; amountCents: number; capture: boolean }) {
    chargeCalls.push(order.orderId);
    if (declineCharge) return Promise.reject(new Error("card_declined"));
    return Promise.resolve({
      paymentId: "pi_1",
      amountCents: order.amountCents,
      status: "succeeded",
    });
  }

  override refund(refund: { orderId: string; paymentId: string; amountCents: number; refundNumber: number }) {
    refundCalls.push(refund);
    return Promise.resolve({ movementId: `re_${String(refund.refundNumber)}`, status: "succeeded" });
  }

  override capture(capture: { orderId: string; paymentId: string; shipment: number; amountCents: number }) {
    captureCalls.push(capture);
    return Promise.resolve({ movementId: `cap_${String(capture.shipment)}`, status: "succeeded" });
  }
}

@Injectable({
  effect: "writes-idempotent",
  reason: "unit test double",
})
class FakePaymentBooksService extends PaymentBooksService {
  constructor() {
    super(undefined as never, undefined as never, undefined as never, undefined as never);
  }

  override book(orderId: string, paymentId: string): Promise<void> {
    bookedCalls.push([orderId, paymentId]);
    return Promise.resolve();
  }

  override assertOrdersPayment(orderId: string): void {
    if (wrongOwner) throw new PaymentOwnershipError(orderId);
  }
}

@Injectable({ effect: "writes-db" })
class FakeBooksRepository extends BooksRepository {
  constructor() {
    super({ ensureSchema: () => undefined } as unknown as SqliteConnection);
  }

  override apply = vi.fn(() => {
    appliedEventsCount += 1;
    return { applied: appliedEventsCount };
  });
}

@Injectable({ effect: "reads" })
class FakeBooksLookupRepository extends BooksLookupRepository {
  constructor() {
    super({ ensureSchema: () => undefined } as unknown as SqliteConnection);
  }

  override assertOrdersPayment(_tenantId: string, orderId: string): void {
    if (wrongOwner) throw new PaymentOwnershipError(orderId);
  }
}

const SERVICES = [
  FakeGatewayPayments,
  FakePaymentBooksService,
  FakeBooksRepository,
  FakeBooksLookupRepository,
];

describe("12-payment-gateways — Actions, Books Services & Budgets", () => {
  it("ChargeOrderAction books a gateway charge and propagates gateway errors", async () => {
    declineCharge = false;
    bookedCalls.length = 0;
    const runner = testUnit(ChargeOrderAction, { services: SERVICES });

    const ok = await runner({
      order: { orderId: "ord-1", amountCents: 2_500, capture: true, failShipping: false },
    });
    expect(ok.output).toEqual({ orderId: "ord-1", paymentId: "pi_1", amountCents: 2_500 });
    expect(bookedCalls).toEqual([["ord-1", "pi_1"]]);

    declineCharge = true;
    try {
      await expect(
        runner({
          order: { orderId: "ord-2", amountCents: 2_500, capture: true, failShipping: false },
        }),
      ).rejects.toThrow("card_declined");
    } finally {
      declineCharge = false;
    }
  });

  it("RefundOrderAction verifies payment ownership before sending refund #1", async () => {
    wrongOwner = false;
    refundCalls.length = 0;
    const runner = testUnit(RefundOrderAction, { services: SERVICES });

    await runner({
      payment: { orderId: "ord-1", paymentId: "pi_1", amountCents: 2_500 },
    });
    expect(refundCalls).toEqual([
      { orderId: "ord-1", paymentId: "pi_1", amountCents: 2_500, refundNumber: 1 },
    ]);

    wrongOwner = true;
    try {
      await expect(
        runner({
          payment: { orderId: "ord-1", paymentId: "pi_foreign", amountCents: 2_500 },
        }),
      ).rejects.toThrow(PaymentOwnershipError);
    } finally {
      wrongOwner = false;
    }
  });

  it("RefundPaymentAction and CaptureShipmentAction enforce payment ownership", async () => {
    wrongOwner = false;
    const refundRunner = testUnit(RefundPaymentAction, { services: SERVICES });
    const refunded = await refundRunner({
      refund: { orderId: "ord-1", paymentId: "pi_1", amountCents: 1_000, refundNumber: 2 },
    });
    expect(refunded.output).toEqual({ movementId: "re_2", status: "succeeded" });

    const captureRunner = testUnit(CaptureShipmentAction, { services: SERVICES });
    const captured = await captureRunner({
      capture: { orderId: "ord-1", paymentId: "pi_1", shipment: 1, amountCents: 1_500 },
    });
    expect(captured.output).toEqual({ movementId: "cap_1", status: "succeeded" });

    wrongOwner = true;
    try {
      await expect(
        refundRunner({
          refund: { orderId: "ord-1", paymentId: "pi_other", amountCents: 1_000, refundNumber: 2 },
        }),
      ).rejects.toThrow(PaymentOwnershipError);
      await expect(
        captureRunner({
          capture: { orderId: "ord-1", paymentId: "pi_other", shipment: 1, amountCents: 1_500 },
        }),
      ).rejects.toThrow(PaymentOwnershipError);
    } finally {
      wrongOwner = false;
    }
  });

  it("ApplyGatewayEventAction deduplicates identical webhooks and rejects conflicting payloads", async () => {
    wrongOwner = false;
    appliedEventsCount = 0;
    const runner = testUnit(ApplyGatewayEventAction, { services: SERVICES });
    const event = {
      eventId: "evt_1",
      eventCode: "REFUND",
      paymentId: "pi_1",
      orderId: "ord-1",
      amountCents: 1_000,
    };

    const first = await runner({ event });
    const replay = await runner({ event });
    expect(first.output).toEqual({ movementId: "evt_1", status: "ran" });
    expect(replay.output).toEqual({ movementId: "evt_1", status: "replayed" });
    expect(appliedEventsCount).toBe(1);

    await expect(runner({ event: { ...event, amountCents: 2_000 } })).rejects.toBeInstanceOf(
      IdempotencyError.KeyConflict,
    );
  });

  it("ShipOrderAction returns tracking or rejects with CarrierRefusedError", async () => {
    const runner = testUnit(ShipOrderAction);
    const ok = await runner({
      order: { orderId: "ord-1", amountCents: 2_500, capture: true, failShipping: false },
      payment: { orderId: "ord-1", paymentId: "pi_1", amountCents: 2_500 },
    });
    expect(ok.output).toEqual({ trackingNumber: "track-pi_1" });

    await expect(
      runner({
        order: { orderId: "ord-1", amountCents: 2_500, capture: true, failShipping: true },
        payment: { orderId: "ord-1", paymentId: "pi_1", amountCents: 2_500 },
      }),
    ).rejects.toThrow(CarrierRefusedError);
  });

  it("BooksLookupRepository and PaymentBooksService isolate tenants and orders", async () => {
    const conn = memorySqliteConnection();
    const repo = new BooksRepository(conn);
    const lookup = new BooksLookupRepository(conn);
    repo.bookPayment({ tenantId: "tenant-a", paymentId: "pi_a", orderId: "ord-a" });

    expect(() => {
      lookup.assertOrdersPayment("tenant-a", "ord-a", "pi_a");
    }).not.toThrow();
    expect(() => {
      lookup.assertOrdersPayment("tenant-a", "ord-other", "pi_a");
    }).toThrow(PaymentOwnershipError);
    expect(() => {
      lookup.assertOrdersPayment("tenant-b", "ord-a", "pi_a");
    }).toThrow(PaymentOwnershipError);

    const booksRunner = testService(PaymentBooksService);
    const mockRepo = booksRunner.mockService(BooksRepository);
    mockRepo.bookPayment.mockReturnValue({ orderId: "ord-1" });
    const mockLookup = booksRunner.mockService(BooksLookupRepository);
    mockLookup.assertOrdersPayment.mockImplementation((tenantId: string, orderId: string, paymentId: string) => {
      if (!(paymentId === "pi_1" && orderId === "ord-1" && tenantId === "default")) throw new PaymentOwnershipError(orderId);
    });

    await booksRunner.run((svc) => svc.book("ord-1", "pi_1"));
    await booksRunner.run((svc) => svc.book("ord-1", "pi_1"));
    expect(mockRepo.bookPayment.mock.calls).toHaveLength(1);

    await booksRunner.run((svc) => {
      svc.assertOrdersPayment("ord-1", "pi_1");
    });
    await expect(
      booksRunner.run((svc) => {
        svc.assertOrdersPayment("ord-1", "pi_wrong");
      }),
    ).rejects.toThrow(PaymentOwnershipError);
  });

  it("Budgets enforce daily and execution spend ceilings", async () => {
    expect(
      (await testUnit(GatewaysApplicationDailyBudget).run((b) => b.maxSpend())).output,
    ).toEqual(usd(1));
    expect((await testUnit(GatewaysTenantDailyBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(1),
    );
    expect((await testUnit(GatewaysExecutionBudget).run((b) => b.maxSpend())).output).toEqual(
      usd(0.01),
    );
  });
});
