import { Workflow, onStart, Ttl } from "@agboss/core";
import { RefundSupportAgent } from "../../agents/refund-support/refund-support.agent.js";
import { RefundPolicyToolInterceptor } from "../../interceptors/refund-policy.interceptor.js";
import { SupportTicketIdPiiPolicy } from "../../pii-policies/support-ticket-id.pii-policy.js";
import { RefundPolicyRetriever } from "../../retrievers/refund-policy.retriever.js";
import { InMemoryKnowledgeIndexService } from "../../services/in-memory-knowledge-index.service.js";
import { InjectionDetectorService } from "../../services/injection-detector.service.js";
import { OrderBookService } from "../../services/order-book.service.js";
import { RefundLedgerService } from "../../services/refund-ledger.service.js";
import { PolicyDriftCompactionService } from "../../services/policy-drift-compaction.service.js";
import { TicketPatternService } from "../../services/ticket-pattern.service.js";
import { SupportRefundWorkflowFinish } from "./support-refund.workflow-finish.js";
import { SupportRefundWorkflowStart } from "./support-refund.workflow-start.js";

@Workflow({
  name: "support-refund-workflow",
  version: "1.0.0",
  historyTtl: Ttl.Forever,
  flow: [
    onStart(SupportRefundWorkflowStart)
      .toAgent(RefundSupportAgent)
      .toFinish(SupportRefundWorkflowFinish),
  ],
  piiPolicies: [SupportTicketIdPiiPolicy],
  toolInterceptors: [RefundPolicyToolInterceptor],
  providers: [
    OrderBookService,
    RefundLedgerService,
    TicketPatternService,
    InjectionDetectorService,
    PolicyDriftCompactionService,
    InMemoryKnowledgeIndexService,
    RefundPolicyRetriever,
  ],
  executionLimits: { maxSteps: 4 },
})
export class SupportRefundWorkflow {}
