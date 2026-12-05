import { Action, Idempotency, type ActionHandler, type InputOf } from "@agboss/core";
import { hours, seconds } from "@agboss/core/units";
import { SeatReservationDto } from "../dto/seat-reservation.dto.js";

@Action({
  name: "release-seat-compensation-fixed-action",
  description: "Releases the reserved airline seat during saga rollback",
  effect: "idempotent",
  timeout: seconds(10),
  input: { reservation: SeatReservationDto },
  deps: [Idempotency],
})
export class ReleaseSeatCompensationAction
  implements ActionHandler<ReleaseSeatCompensationAction>
{
  constructor(private readonly idempotency: Idempotency) {}

  async execute(input: InputOf<ReleaseSeatCompensationAction>): Promise<void> {
    // the undo reads the reservation code its action wrote: the compiler checks it is on the path
    await this.idempotency.runOnce({
      name: "release-seat",
      ttl: hours(24),
      key: input.reservation.reservationCode,
      withoutFingerprint: true,
      execute: () => ({ released: input.reservation.reservationCode }),
    });
  }
}
