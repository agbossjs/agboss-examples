import { Workflow, onStart, onAction, toAction, Ttl } from "@agboss/core";
import { BuildReceiptAction } from "../../actions/build-receipt.action.js";
import { CalculateInitialShippingAction } from "../../actions/calculate-initial-shipping.action.js";
import { ComputeTaxAction } from "../../actions/compute-tax.action.js";
import { MutateDestinationAction } from "../../actions/mutate-destination.action.js";
import { RecomputeShippingAction } from "../../actions/recompute-shipping.action.js";
import { AddressChangeRouter } from "../../routers/address-change/address-change.router.js";
import { OutdatedDataFixedFinish } from "./outdated-data-fixed.workflow-finish.js";
import { OutdatedDataFixedStart } from "./outdated-data-fixed.workflow-start.js";

@Workflow({
  name: "outdated-data-fixed-workflow",
  version: "0.1.0",
  historyTtl: Ttl.Forever,
  executionLimits: { maxSteps: 8 },
  flow: [
    onStart(OutdatedDataFixedStart)
      .toAction(CalculateInitialShippingAction)
      .toRouter(AddressChangeRouter)
      .onRoute(toAction(MutateDestinationAction)
          .toAction(RecomputeShippingAction)
          .toAction(ComputeTaxAction))
      .onRoute(toAction(ComputeTaxAction)),
    onAction(ComputeTaxAction)
      .toAction(BuildReceiptAction)
      .toFinish(OutdatedDataFixedFinish),
  ],
})
export class OutdatedDataFixedWorkflow {}
