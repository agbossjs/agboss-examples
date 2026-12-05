import {
  Action,
  ExecutionContext,
  Idempotency,
  type ActionHandler,
  type InputOf,
} from "@agboss/core";
import { hours } from "@agboss/core/units";
import { HotelReservationDto } from "../dto/hotel-reservation.dto.js";
import { TravelBookingRequestDto } from "../dto/travel-booking-request.dto.js";
import { FakeHotelService } from "../services/fake-hotel.service.js";

@Action({
  name: "cancel-hotel-compensation-action",
  description: "Releases the held hotel room during saga rollback",
  effect: "idempotent",
  input: {
    request: TravelBookingRequestDto,
    hotel: HotelReservationDto,
  },
  deps: [FakeHotelService, ExecutionContext, Idempotency],
})
export class CancelHotelCompensationAction
  implements ActionHandler<CancelHotelCompensationAction>
{
  constructor(
    private readonly hotel: FakeHotelService,
    private readonly executionContext: ExecutionContext,
    private readonly idempotency: Idempotency,
  ) {}

  async execute(input: InputOf<CancelHotelCompensationAction>): Promise<void> {
    await this.idempotency.runOnce({
      name: "cancel-hotel-compensation",
      ttl: hours(24),
      key: this.executionContext.step.idempotencyKey,
      withoutFingerprint: true,
      execute: () => {
        this.hotel.releaseRoom({
          bookingId: input.request.bookingId,
          hotelReservationId: input.hotel.hotelReservationId,
          idempotencyKey: this.executionContext.step.idempotencyKey,
        });
        return { released: input.hotel.hotelReservationId };
      },
    });
  }
}
