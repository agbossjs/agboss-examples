import { Injectable } from "@agboss/core";
import type { RagRetrieval, RagRetrieveOptions } from "@agboss/core/rag";
import { InMemoryKnowledgeIndexService, type ScoredPolicyChunk } from "../services/in-memory-knowledge-index.service.js";

/**
 * Domain retriever injected into `RefundPolicyRag`.
 * Delegates BM25/TF-IDF token search to `InMemoryKnowledgeIndexService` — the asking tenant's
 * corpus only (agbossjs/agboss#700) — and exposes both AGBoss `RagRetrieval` results and structured
 * `ScoredPolicyChunk` metadata.
 */
@Injectable({ deps: [InMemoryKnowledgeIndexService] })
export class RefundPolicyRetriever {
  constructor(private readonly index: InMemoryKnowledgeIndexService) {}

  retrieveChunks(query: string, tenantId: string, topK = 3): readonly ScoredPolicyChunk[] {
    return this.index.search(query, { topK, tenantId });
  }

  /** The tenant's top-k passages; an aborted signal rejects the promise. */
  retrieve(query: string, options: RagRetrieveOptions): Promise<RagRetrieval> {
    return Promise.resolve().then(() => {
      options.signal.throwIfAborted();
      if (options.tenantId === undefined) {
        throw new Error("the refund policy is per tenant: a retrieval names its tenant"); // fail closed
      }
      const ranked = this.index.search(query, { topK: options.topK, tenantId: options.tenantId });
      return {
        results: ranked.map((chunk) => ({
          id: chunk.id,
          text: chunk.text,
          source: chunk.source,
          score: chunk.score,
        })),
      };
    });
  }

  /** Erases the tenant's refund policy knowledge base (agbossjs/agboss#1471): how many passages went. */
  deleteTenant(tenantId: string): number {
    return this.index.deleteTenant(tenantId);
  }
}
