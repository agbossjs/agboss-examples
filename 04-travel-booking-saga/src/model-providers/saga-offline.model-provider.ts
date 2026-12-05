import {
  CircuitBreakerPolicy,
  ModelCost,
  ModelProvider,
  RetryPolicy,
  TRANSIENT_FAILURES,
} from "@agboss/core/models";
import { minutes, seconds, usd } from "@agboss/core/units";
import { SagaOfflineTransport } from "../../../scripts/tooling/offline-transports.js";
import { ChannelAskMonitorService } from "../channels/corporate-booking-approval.channel.js";

@ModelProvider({
  name: "saga-offline-model-provider",
  description:
    "Deterministic offline transport model provider for travel-booking-saga",
  timeout: seconds(30),
  maxStreamDuration: minutes(2),
  deps: [ChannelAskMonitorService],
  cost: ModelCost.fromPrices({
    "saga-model": { inputPerMillion: usd(1), outputPerMillion: usd(2) },
  }),
  retryPolicy: RetryPolicy.exponential({
    maxAttempts: 2,
    initialDelay: seconds(1),
    maxDelay: seconds(5),
    jitter: false,
    retryOn: TRANSIENT_FAILURES,
  }),
  circuitBreakerPolicy: CircuitBreakerPolicy.fixed({
    failureThreshold: 5,
    failureWindow: minutes(1),
    openDuration: seconds(15),
  }),
})
export class SagaOfflineModelProvider extends SagaOfflineTransport {
  constructor(private readonly monitor: ChannelAskMonitorService) {
    super();
  }

  protected override waitForChannelAsk(): Promise<void> {
    return this.monitor.waitForSent(1);
  }
}
