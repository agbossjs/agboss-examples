import { DatabaseSync } from "node:sqlite";
import { Injectable, bearer, secret } from "@agboss/core";
import { A2AAgent, A2AClient, A2AMesh } from "@agboss/core/a2a";
import { usd } from "@agboss/core/units";
import { BillingInquiryDto } from "../dto/billing-inquiry.dto.js";
import { BillingResolutionDto } from "../dto/billing-resolution.dto.js";

const targetConfigDb = new DatabaseSync(":memory:");
targetConfigDb.exec(`
  CREATE TABLE triage_mesh_target (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    billing_url TEXT NOT NULL,
    api_key TEXT,
    headers_json TEXT NOT NULL
  );
  INSERT INTO triage_mesh_target (id, billing_url, api_key, headers_json)
  VALUES (1, 'http://127.0.0.1:8081/a2a', NULL, '{}');
`);

export function configureTriageMeshTarget(options: {
  readonly billingUrl?: string;
  readonly apiKey?: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}): void {
  const current = readTargetRow();
  targetConfigDb
    .prepare(
      `UPDATE triage_mesh_target
       SET billing_url = ?, api_key = ?, headers_json = ?
       WHERE id = 1`,
    )
    .run(
      options.billingUrl ?? current.billing_url,
      options.apiKey !== undefined ? options.apiKey : current.api_key,
      JSON.stringify(options.extraHeaders ?? {}),
    );
}

function readTargetRow(): {
  billing_url: string;
  api_key: string | null;
  headers_json: string;
} {
  return targetConfigDb
    .prepare("SELECT billing_url, api_key, headers_json FROM triage_mesh_target WHERE id = 1")
    .get() as { billing_url: string; api_key: string | null; headers_json: string };
}

export function getActiveBillingApiKey(): string | undefined {
  return readTargetRow().api_key ?? undefined;
}

export function getActiveBillingBaseUrl(): string {
  return readTargetRow().billing_url;
}

export function getCustomA2aHeaders(): Record<string, string> {
  return JSON.parse(readTargetRow().headers_json) as Record<string, string>;
}

@Injectable({ effect: "reads" })
export class BillingTargetConfigService {
  baseUrl(): string {
    return getActiveBillingBaseUrl();
  }

  apiKey(): string | undefined {
    return getActiveBillingApiKey();
  }

  extraHeaders(): Record<string, string> {
    return getCustomA2aHeaders();
  }
}

@A2AAgent({
  name: "billing-a2a-agent",
  url: "http://127.0.0.1:8081/a2a",
  effect: "reads",
  deps: [BillingTargetConfigService],
  target: {
    application: "billing-application",
    skill: "billing-workflow-start",
  },
  input: BillingInquiryDto,
  output: BillingResolutionDto,
  costPerCall: usd(0.002),
  mesh: A2AMesh.Required,
  headers: { authorization: bearer(secret("BILLING_API_KEY")) },
})
export class BillingA2AAgent extends A2AClient<BillingInquiryDto, BillingResolutionDto> {
  constructor(private readonly targetConfig: BillingTargetConfigService) {
    super();
  }

  /** A test points the gateway at its own billing server and key; with none set, the declared header is the key. */
  protected override getHeaders(): Promise<Record<string, string>> {
    const apiKey = this.targetConfig.apiKey();
    return Promise.resolve({
      ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
      ...this.targetConfig.extraHeaders(),
    });
  }
}
