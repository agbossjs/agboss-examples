import {
  Action,
  ExecutionContext,
  Idempotency,
  type ActionHandler,
  type InputOf,
} from "@agboss/core";
import { hours } from "@agboss/core/units";
import { FlightReservationDto } from "../dto/flight-reservation.dto.js";
import { TravelBookingRequestDto } from "../dto/travel-booking-request.dto.js";
import { FakeAirlineService } from "../services/fake-airline.service.js";

@Action({
  name: "cancel-flight-compensation-action",
  description: "Releases the held airline seat during saga rollback",
  effect: "idempotent",
  input: {
    request: TravelBookingRequestDto,
    flight: FlightReservationDto,
  },
  deps: [FakeAirlineService, ExecutionContext, Idempotency],
})
export class CancelFlightCompensationAction
  implements ActionHandler<CancelFlightCompensationAction>
{
  constructor(
    private readonly airline: FakeAirlineService,
    private readonly executionContext: ExecutionContext,
    private readonly idempotency: Idempotency,
  ) {}

  async execute(input: InputOf<CancelFlightCompensationAction>): Promise<void> {
    await this.idempotency.runOnce({
      name: "cancel-flight-compensation",
      ttl: hours(24),
      key: this.executionContext.step.idempotencyKey,
      withoutFingerprint: true,
      execute: () => {
        this.airline.releaseSeat({
          bookingId: input.request.bookingId,
          flightReservationId: input.flight.flightReservationId,
          idempotencyKey: this.executionContext.step.idempotencyKey,
        });
        return { released: input.flight.flightReservationId };
      },
    });
  }
}
