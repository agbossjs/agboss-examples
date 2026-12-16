// Independent example, not affiliated with Cohere; "Cohere" names only its public API. Read on
// 2026-11-02: https://docs.cohere.com/reference/rerank, https://docs.cohere.com/docs/rerank-overview,
// pricing https://cohere.com/pricing — check them before relying on this code.
// one entry for a reranker's author (agbossjs/agboss#818): RagSearchResultDto too
import { RagReranker, RerankFailurePolicy, type RagSearchResultDto, type RerankOptions, type RerankResult } from "@agboss/core/rag";
import { usd } from "@agboss/core/units";
import { CohereClientService } from "../services/cohere-client.service.js";

/** The rerank model (the SDK's own reference example). */
export const COHERE_RERANK_MODEL = "rerank-v4.0-pro";

/**
 * USD per search unit (one query over up to 100 documents) — a placeholder: put your contract's
 * price here (https://cohere.com/pricing). It is what the budgets count for each reranking.
 */
export const USD_PER_SEARCH_UNIT = 0.002;

/** Cohere Rerank on its official SDK, as a code `@RagReranker`: the candidates in, their indexes out. */
@RagReranker({
  name: "cohere-reranker",
  description: "Cohere Rerank (cohere-ai)",
  candidates: 30,
  onFailure: RerankFailurePolicy.Fallback, // a 503 gives the agent the retriever's own first topK
  deps: [CohereClientService],
})
export class CohereReranker {
  constructor(private readonly cohereClientService: CohereClientService) {}

  async rerank(
    query: string,
    candidates: readonly RagSearchResultDto[],
    options: RerankOptions,
  ): Promise<RerankResult> {
    const response = await this.cohereClientService.client.rerank(
      {
        model: COHERE_RERANK_MODEL,
        query,
        documents: candidates.map((candidate) => candidate.text),
        topN: options.topK,
      },
      { abortSignal: options.signal },
    );
    // each result names a candidate by its index: the core checks they are the candidates given —
    // by the passage's id when it has one (agbossjs/agboss#1519), else by its source and text
    const results = response.results.flatMap(({ index, relevanceScore }) => {
      const candidate = candidates[index];
      if (candidate === undefined) return [];
      const { id, source, text } = candidate;
      return [{ ...(id === undefined ? {} : { id }), source, text, score: relevanceScore }];
    });
    const searchUnits = response.meta?.billedUnits?.searchUnits ?? 1;
    return { results, costUsd: usd(searchUnits * USD_PER_SEARCH_UNIT) };
  }
}
