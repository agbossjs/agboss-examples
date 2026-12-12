import { Application } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { SagaApplicationDailyBudget } from "./budgets/saga-application-daily.budget.js";
import { SagaExecutionBudget } from "./budgets/saga-execution.budget.js";
import { SagaTenantDailyBudget } from "./budgets/saga-tenant-daily.budget.js";
import {
  BookingApprovalChannelSelector,
  ChannelAskMonitorService,
  ChannelInboxService,
  CorporateBookingApprovalChannel,
  DeputyBookingApprovalChannel,
} from "./channels/corporate-booking-approval.channel.js";
import { TravelSagaDatabaseStorage } from "./storages/travel-saga.database-storage.js";
import { SagaOfflineModelProvider } from "./model-providers/saga-offline.model-provider.js";
import { BudgetSagaWorkflow } from "./workflows/budget-saga/budget-saga.workflow.js";
import { HitlHoldSagaWorkflow } from "./workflows/hitl-hold-saga/hitl-hold-saga.workflow.js";
import { PaymentSagaWorkflow } from "./workflows/payment-saga/payment-saga.workflow.js";
import { QuorumSagaWorkflow } from "./workflows/quorum-saga/quorum-saga.workflow.js";

@Application({
  name: "travel-booking-saga-application",
  version: "0.1.2",
  storage: TravelSagaDatabaseStorage,
  modelProvider: SagaOfflineModelProvider,
  workflows: [
    PaymentSagaWorkflow,
    BudgetSagaWorkflow,
    HitlHoldSagaWorkflow,
    QuorumSagaWorkflow,
  ],
  providers: [
    SagaOfflineModelProvider,
    ChannelInboxService,
    ChannelAskMonitorService,
  ],
  channels: [CorporateBookingApprovalChannel, DeputyBookingApprovalChannel],
  channelSelectors: [BookingApprovalChannelSelector],
  budgets: [
    SagaApplicationDailyBudget,
    SagaTenantDailyBudget,
    SagaExecutionBudget,
  ],
  defaults: {
    actions: { timeout: seconds(15) },
    models: { maxTokens: 512 },
  },
})
export class TravelBookingSagaApplication {}
