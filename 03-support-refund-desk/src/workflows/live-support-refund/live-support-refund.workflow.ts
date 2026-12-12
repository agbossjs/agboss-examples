import { Workflow, onStart, Ttl } from "@agboss/core";
import { LiveRefundSupportAgent } from "../../agents/live-refund-support/live-refund-support.agent.js";
import { RefundPolicyToolInterceptor } from "../../interceptors/refund-policy.interceptor.js";
import { SupportTicketIdPiiPolicy } from "../../pii-policies/support-ticket-id.pii-policy.js";
import { RefundPolicyRetriever } from "../../retrievers/refund-policy.retriever.js";
import { InMemoryKnowledgeIndexService } from "../../services/in-memory-knowledge-index.service.js";
import { InjectionDetectorService } from "../../services/injection-detector.service.js";
import { OrderBookService } from "../../services/order-book.service.js";
import { RefundLedgerService } from "../../services/refund-ledger.service.js";
import { PolicyDriftCompactionService } from "../../services/policy-drift-compaction.service.js";
import { TicketPatternService } from "../../services/ticket-pattern.service.js";
import { LiveSupportRefundWorkflowFinish } from "./live-support-refund.workflow-finish.js";
import { LiveSupportRefundWorkflowStart } from "./live-support-refund.workflow-start.js";

@Workflow({
  name: "live-support-refund-workflow",
  version: "1.0.0",
  historyTtl: Ttl.Forever,
  flow: [
    onStart(LiveSupportRefundWorkflowStart)
      .toAgent(LiveRefundSupportAgent)
      .toFinish(LiveSupportRefundWorkflowFinish),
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
export class LiveSupportRefundWorkflow {}
