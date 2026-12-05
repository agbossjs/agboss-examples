import { Injectable, type InferEnv } from "@agboss/core";
import { scalingEnv } from "../scaling.env.js";
import { parseLedgerEntry, type LedgerEntryDto } from "./ledger.client.js";

/** Read-only lookup client for checking whether the external ledger already recorded a job. */
@Injectable({ effect: "reads", deps: [scalingEnv] })
export class LedgerLookupClient {
  constructor(private readonly settings: InferEnv<typeof scalingEnv>) {}

  async find(jobId: string, signal: AbortSignal): Promise<LedgerEntryDto | undefined> {
    const url = `${this.settings.ledgerUrl}/ledger?jobId=${encodeURIComponent(jobId)}`;
    const response = await fetch(url, { signal });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`the ledger lookup failed: HTTP ${String(response.status)}`);
    return parseLedgerEntry(await response.json());
  }
}
