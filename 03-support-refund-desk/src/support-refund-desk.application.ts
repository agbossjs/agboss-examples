import { Application } from "@agboss/core";
import { hours, seconds } from "@agboss/core/units";
import { OnCallRefundApproverChannel } from "./channels/on-call-refund-approver.channel.js";
import { OnCallSeniorApproverChannel } from "./channels/on-call-senior-approver.channel.js";
import { SupportAppDailyBudget } from "./budgets/support-app-daily.budget.js";
import { SupportExecutionBudget } from "./budgets/support-execution.budget.js";
import { SupportTenantDailyBudget } from "./budgets/support-tenant-daily.budget.js";
import { RECEIPT_LIVE } from "./config/receipt-live.js";
import { SupportExecutionContext } from "./contexts/support-execution.context.js";
import { SupportTenantContext } from "./contexts/support-tenant.context.js";
import { AuditTrailToolInterceptor } from "./interceptors/audit.interceptor.js";
import { GroundedAnswerJudge } from "./judges/grounded-answer/grounded-answer.judge.js";
import { OpenRouterModelProvider } from "./model-providers/openrouter.model-provider.js";
import { SupportDeskDatabaseStorage } from "./storages/support-desk.database-storage.js";
import { SupportOfflineModelProvider } from "./model-providers/support-offline.model-provider.js";
import { CustomerContactPiiPolicy } from "./pii-policies/customer-contact.pii-policy.js";
import { RefundDeskPauseListener } from "./listeners/refund-desk.pause-listener.js";
import { ApprovalInboxService } from "./services/approval-inbox.service.js";
import { OnCallLogService } from "./services/on-call-log.service.js";
import { LiveSupportRefundWorkflow } from "./workflows/live-support-refund/live-support-refund.workflow.js";
import { ReceiptCheckWorkflow } from "./workflows/receipt-check/receipt-check.workflow.js";
import { RefundApprovalWorkflow } from "./workflows/refund-approval/refund-approval.workflow.js";
import { StrictReceiptCheckWorkflow } from "./workflows/strict-receipt-check/strict-receipt-check.workflow.js";
import { SupportRefundWorkflow } from "./workflows/support-refund/support-refund.workflow.js";

@Application({
  name: "support-refund-desk-application",
  version: "1.0.0",
  tenantContext: SupportTenantContext,
  executionContext: SupportExecutionContext,
  storage: SupportDeskDatabaseStorage,
  // every model: the offline provider, or — `npm run demo:files:live`, the receipt workflows only — the real OpenRouter
  modelProvider: RECEIPT_LIVE ? OpenRouterModelProvider : SupportOfflineModelProvider,
  workflows: [
    SupportRefundWorkflow,
    LiveSupportRefundWorkflow,
    RefundApprovalWorkflow,
    ReceiptCheckWorkflow,
    StrictReceiptCheckWorkflow,
  ],
  budgets: [SupportAppDailyBudget, SupportTenantDailyBudget, SupportExecutionBudget],
  piiPolicies: [CustomerContactPiiPolicy],
  toolInterceptors: [AuditTrailToolInterceptor],
  providers: [
    ...(RECEIPT_LIVE ? [OpenRouterModelProvider] : [SupportOfflineModelProvider]),
    OnCallRefundApproverChannel,
    OnCallSeniorApproverChannel,
    RefundDeskPauseListener,
    ApprovalInboxService,
    OnCallLogService,
    GroundedAnswerJudge,
  ],
  retention: { executionRecords: hours(24 * 30), pauseRecords: hours(24) },
  executionLimits: { shutdownTimeout: seconds(15) },
  defaults: {
    models: { temperature: 0, maxTokens: 2048 },
    actions: { timeout: seconds(15) },
    // the receipt photo's redaction: flash-lite (the default) sometimes answers in pixels, not the fractions asked for; the call is then refused, fail closed
    files: { redactionModel: "google/gemini-2.5-flash" },
  },
})
export class SupportRefundDeskApplication {}
