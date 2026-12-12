import { ExecutionContext, Tool, type ToolHandler } from "@agboss/core";
import { A2AClient } from "@agboss/core/a2a";
import { seconds } from "@agboss/core/units";
import {
  BillingA2AAgent,
  BillingTargetConfigService,
} from "../a2a/billing.a2a-agent.js";
import { BillingInquiryDto } from "../dto/billing-inquiry.dto.js";
import { BillingResolutionDto } from "../dto/billing-resolution.dto.js";

@Tool({
  name: "ask-billing-tool",
  description: "Delegates invoice resolution to BillingApplication over A2A",
  effect: "at-least-once",
  reason: "A2A client sends inquiry to remote billing application over loopback HTTP",
  input: BillingInquiryDto,
  output: BillingResolutionDto,
  timeout: seconds(30),
  deps: [BillingA2AAgent, BillingTargetConfigService, ExecutionContext],
})
export class AskBillingTool implements ToolHandler<BillingInquiryDto, BillingResolutionDto> {
  constructor(
    private readonly billingA2AAgent: BillingA2AAgent,
    private readonly targetConfig: BillingTargetConfigService,
    private readonly executionContext: ExecutionContext,
  ) {}

  execute(inquiry: BillingInquiryDto): Promise<BillingResolutionDto> {
    const activeBillingBaseUrl = this.targetConfig.baseUrl();
    const client =
      activeBillingBaseUrl === "http://127.0.0.1:8081/a2a"
        ? this.billingA2AAgent
        : new A2AClient<BillingInquiryDto, BillingResolutionDto>({
            url: activeBillingBaseUrl,
            contract: {
              application: "billing-application",
              skill: "billing-workflow-start",
              input: BillingInquiryDto,
              output: BillingResolutionDto,
            },
            headers: {
              authorization: `Bearer ${this.targetConfig.apiKey() ?? ""}`,
              ...this.targetConfig.extraHeaders(),
            },
          });
    return client.execute(inquiry, { signal: this.executionContext.signal });
  }
}
