import { Action, type ActionHandler, type InputOf } from "@agboss/core";
import { SeatReservationDto } from "../dto/seat-reservation.dto.js";

@Action({
  name: "release-seat-compensation-fixed-action",
  description: "Releases the reserved airline seat during saga rollback",
  input: { reservation: SeatReservationDto },
})
export class ReleaseSeatCompensationAction
  implements ActionHandler<ReleaseSeatCompensationAction>
{
  async execute(input: InputOf<ReleaseSeatCompensationAction>): Promise<void> {
    // the undo reads the reservation code its action wrote: the compiler checks it is on the path
    await Promise.resolve(input.reservation.reservationCode);
  }
}
