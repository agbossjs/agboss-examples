import { ApplicationContext, createApp } from "@agboss/core";
import type { CheckoutRequestDto } from "../../src/dto/checkout-request.dto.js";
import { CheckoutWorkflowStart } from "../../src/workflows/checkout/checkout.workflow-start.js";
import { PodApplication } from "./pod.application.js";

/**
 * One pod of the real-process scenarios (PS2, PS5): the application on the shared SQLite file
 * (`SQLITE_PATH`), told over IPC what to execute. Its recovery sweep runs by itself,
 * on the pod's clock (`PodClock`) — a lease of 30 s and a sweep every 30 s, in 5 s of real time each.
 */
const app = await createApp(PodApplication);
process.on("message", (message: { readonly execute?: CheckoutRequestDto }) => {
  const order = message.execute;
  if (order === undefined) return;
  app.execute(CheckoutWorkflowStart, order).then(
    () => process.send?.({ ended: "finished" }),
    (error: unknown) => process.send?.({ ended: error instanceof Error ? error.name : "failed" }),
  );
});
process.send?.({ ready: app.resolve(ApplicationContext).instanceId });
