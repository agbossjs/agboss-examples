import {
  Rag,
  RagScope,
  RagSource,
  type RagDeleteOptions,
  type RagRetrieval,
  type RagRetrieveOptions,
} from "@agboss/core/rag";
import { RefundPolicyRetriever } from "../retrievers/refund-policy.retriever.js";
import { getActivePolicyVersion, setActivePolicyVersion } from "../services/in-memory-knowledge-index.service.js";

export { getActivePolicyVersion, setActivePolicyVersion };

/**
 * Each tenant's own refund policy (agbossjs/agboss#700, #796): every retrieval reads the
 * execution's `tenantId` — another tenant's policy is never returned. Proved by
 * `ragSourceContract` (`tests/rag/refund-policy.rag-contract.test.ts`).
 */
@Rag({
  name: "refund-policy-rag",
  description: "Active customer support refund policy knowledge base",
  scope: RagScope.Tenant,
  topK: 3,
  deps: [RefundPolicyRetriever],
})
export class RefundPolicyRag extends RagSource {
  constructor(private readonly retriever: RefundPolicyRetriever) {
    super();
  }

  protected override retrieve(query: string, options: RagRetrieveOptions): Promise<RagRetrieval> {
    return this.retriever.retrieve(query, options);
  }

  /**
   * A tenant's erasure (agbossjs/agboss#1471, #1519): a `RagScope.Tenant` source has one scope per
   * tenant, its id the tenant's — so `scopeId` absent or the tenant's own erases the tenant's whole
   * policy, and any other `scopeId` names no scope of this source: nothing goes.
   */
  protected override deleteScope(options: RagDeleteOptions): number {
    if (options.scopeId !== undefined && options.scopeId !== options.tenantId) return 0;
    return this.retriever.deleteTenant(options.tenantId);
  }
}
