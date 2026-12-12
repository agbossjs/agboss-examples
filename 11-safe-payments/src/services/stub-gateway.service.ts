import { Injectable, defineEnv, env, secret, type InferEnv } from "@agboss/core";
import { StubGatewayClient } from "../stub/stub-gateway.client.js";

/**
 * Where the stub gateway is, read once when the application starts. The default address is a port nothing
 * listens on: no real gateway is ever called. The webhook secret is optional here — only the webhook receiver
 * reads it, and whoever starts the stub gives it. Your project has its gateway's SDK client here instead,
 * configured from its own variables.
 */
export const stubGatewayEnv = defineEnv({
  /** The stub gateway's base URL (`http://127.0.0.1:<port>`), set by whoever starts it. */
  url: env("STUB_GATEWAY_URL", { default: "http://127.0.0.1:9" }),
  /** The secret the stub signs its webhooks with (`Stub-Signature`). */
  webhookSecret: secret.optional("STUB_WEBHOOK_SECRET"),
});

/** The part of the gateway's client that only reads: what a recovery or an event handler may ask. */
export type StubGatewayLookupClient = Pick<StubGatewayClient, "getCharge" | "findByReference" | "refundsOf">;

/**
 * The gateway's reads (agbossjs/agboss#1459): a charge's status, a lookup by reference, a charge's
 * refunds. A facade that owns `Idempotency` asks them outside `sendOnce`'s `send` — in a `recovery`, or
 * to read a charge's status — so they are a service of their own that says `reads`; the writing
 * `StubGatewayService` below is reached only inside `send`.
 */
@Injectable({ effect: "reads", deps: [stubGatewayEnv] })
export class StubGatewayLookupService {
  constructor(private readonly stub: InferEnv<typeof stubGatewayEnv>) {}

  lookup(): StubGatewayLookupClient {
    return new StubGatewayClient(this.stub.url);
  }
}

@Injectable({ effect: "writes-external", deps: [stubGatewayEnv] })
export class StubGatewayService {
  constructor(protected readonly stub: InferEnv<typeof stubGatewayEnv>) {}

  get baseUrl(): string {
    return this.stub.url;
  }

  client(): StubGatewayClient {
    return new StubGatewayClient(this.stub.url);
  }

  /** The secret webhooks are signed with; a receiver without one refuses every webhook. */
  webhookSecret(): string {
    const secretOf = this.stub.webhookSecret;
    if (secretOf === undefined) throw new Error("STUB_WEBHOOK_SECRET is not set: no webhook can be verified");
    return secretOf.reveal();
  }
}
