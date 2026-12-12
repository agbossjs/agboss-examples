import { Action, type ActionHandler, type InputOf, type OutputOf } from "@agboss/core";
import { FlightReservationDto } from "../dto/flight-reservation.dto.js";
import { HotelReservationDto } from "../dto/hotel-reservation.dto.js";
import { TravelBookingOutcomeDto } from "../dto/travel-booking-outcome.dto.js";
import { TravelBookingRequestDto } from "../dto/travel-booking-request.dto.js";

@Action({
  name: "format-rolled-back-booking-action",
  description:
    "Formats a clean ROLLED_BACK outcome after LIFO compensations run on the error side-path",
  effect: "read-only",
  input: {
    request: TravelBookingRequestDto,
    flight: FlightReservationDto,
    hotel: HotelReservationDto,
  },
  output: TravelBookingOutcomeDto,
})
export class FormatRolledBackBookingAction implements ActionHandler<FormatRolledBackBookingAction> {
  async execute(
    input: InputOf<FormatRolledBackBookingAction>,
  ): Promise<OutputOf<FormatRolledBackBookingAction>> {
    return Object.assign(new TravelBookingOutcomeDto(), {
      bookingId: input.request.bookingId,
      status: "ROLLED_BACK",
      flightReservationId: input.flight.flightReservationId,
      hotelReservationId: input.hotel.hotelReservationId,
      summary: `Rolled back ${input.hotel.hotelReservationId} then ${input.flight.flightReservationId} after payment decline`,
    });
  }
}
