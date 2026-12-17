import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Injectable } from "@agboss/core";

const FIXTURES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");
const CURRENT_POLICY_MD = readFileSync(join(FIXTURES_DIR, "refund-policy-current.md"), "utf8");
const OLD_POLICY_MD = readFileSync(join(FIXTURES_DIR, "refund-policy-old.md"), "utf8");

export type PolicyVersion = "current" | "old";

const policyStateDb = new DatabaseSync(":memory:");
policyStateDb.exec(`
  CREATE TABLE IF NOT EXISTS active_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version TEXT NOT NULL
  );
  INSERT OR IGNORE INTO active_policy (id, version) VALUES (1, 'current');
`);

export function setActivePolicyVersion(version: PolicyVersion): void {
  policyStateDb.prepare("UPDATE active_policy SET version = ? WHERE id = 1").run(version);
}

export function getActivePolicyVersion(): PolicyVersion {
  const row = policyStateDb.prepare("SELECT version FROM active_policy WHERE id = 1").get() as
    | { version: PolicyVersion }
    | undefined;
  return row?.version ?? "current";
}

export interface IndexedPolicyChunk {
  readonly policyId: string;
  readonly title: string;
  readonly text: string;
  readonly source: string;
  readonly version: PolicyVersion;
  readonly termFrequencies: ReadonlyMap<string, number>;
  readonly length: number;
}

export interface ScoredPolicyChunk {
  /** The passage's id in the index, `${source}#${chunkIndex}` (agbossjs/agboss#1519): stable across re-indexes of the same document. */
  readonly id: string;
  readonly policyId: string;
  readonly text: string;
  readonly source: string;
  readonly score: number;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .split(/\s+/u)
    .filter((token) => token.length >= 2);
}

function hydrateChunk(
  policyId: string,
  title: string,
  text: string,
  source: string,
  version: PolicyVersion,
): IndexedPolicyChunk {
  const tokens = tokenize(text);
  const tf = new Map<string, number>();
  for (const token of tokens) {
    tf.set(token, (tf.get(token) ?? 0) + 1);
  }
  return {
    policyId,
    title,
    text,
    source,
    version,
    termFrequencies: tf,
    length: Math.max(tokens.length, 1),
  };
}

function parseMarkdownSections(
  markdown: string,
  sourceFile: string,
  version: PolicyVersion,
): IndexedPolicyChunk[] {
  const sections = markdown
    .split(/\n(?=##\s)/u)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith("## "));

  return sections.map((section, idx) => {
    const firstLineEnd = section.indexOf("\n");
    const headerLine = firstLineEnd >= 0 ? section.slice(0, firstLineEnd) : section;
    const bracketMatch = /\[([a-z0-9-]+)\]/iu.exec(headerLine);
    const policyId = bracketMatch?.[1] ?? `section-${String(idx + 1)}`;
    const title = headerLine.replace(/^##\s*\d*\.?\s*/u, "").trim();
    return hydrateChunk(policyId, title, section, `${sourceFile}#${policyId}`, version);
  });
}

/** The id of a document's `chunkIndex`-th passage, as every RAG source names it (agbossjs/agboss#1519). */
const passageIdOf = (source: string, chunkIndex: number): string => `${source}#${String(chunkIndex)}`;

/** The tenant whose refund policy the fixtures are (the demo's, the scenarios' and the evals'). */
export const POLICY_TENANT = "acme";

/** A document of a tenant's knowledge base: what a result cites, and its text. */
export interface PolicyDocument {
  readonly source: string;
  readonly text: string;
}

/**
 * SQLite-backed BM25 / TF-IDF knowledge index, **per tenant** (agbossjs/agboss#700, #796):
 * each tenant's corpus is stored in SQLite keyed by tenantId and version, with zero mutable
 * in-process collection fields.
 */
@Injectable({ effect: "reads" })
export class InMemoryKnowledgeIndexService {
  readonly #db = new DatabaseSync(":memory:");

  constructor() {
    this.#db.exec(`
      CREATE TABLE tenant_chunks (
        tenant_id TEXT NOT NULL,
        version TEXT NOT NULL,
        ord INTEGER NOT NULL,
        policy_id TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        source TEXT NOT NULL,
        chunk_index INTEGER NOT NULL
      );
    `);
    const insert = this.#insert();
    // each section of a policy file is a document of its own (its source cites the section): its one passage is chunk 0
    parseMarkdownSections(CURRENT_POLICY_MD, "refund-policy-current.md", "current").forEach(
      (chunk, ord) => {
        insert.run(POLICY_TENANT, "current", ord, chunk.policyId, chunk.title, chunk.text, chunk.source, 0);
      },
    );
    parseMarkdownSections(OLD_POLICY_MD, "refund-policy-old.md", "old").forEach((chunk, ord) => {
      insert.run(POLICY_TENANT, "old", ord, chunk.policyId, chunk.title, chunk.text, chunk.source, 0);
    });
  }

  #insert() {
    return this.#db.prepare(
      `INSERT INTO tenant_chunks (tenant_id, version, ord, policy_id, title, text, source, chunk_index)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  /** Makes `documents` the whole knowledge base of `tenantId` (both versions), replacing its old one. */
  replaceDocuments(tenantId: string, documents: readonly PolicyDocument[]): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("DELETE FROM tenant_chunks WHERE tenant_id = ?").run(tenantId);
      const insert = this.#insert();
      for (const version of ["current", "old"] as const) {
        // a document is one passage: its chunk 0
        documents.forEach((doc, ord) => {
          insert.run(tenantId, version, ord, doc.source, doc.source, doc.text, doc.source, 0);
        });
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Erases the tenant's whole knowledge base, every policy version of it (agbossjs/agboss#1471): how
   * many passages went. Another tenant's passages stay.
   */
  deleteTenant(tenantId: string): number {
    const { changes } = this.#db.prepare("DELETE FROM tenant_chunks WHERE tenant_id = ?").run(tenantId);
    return Number(changes);
  }

  search(
    query: string,
    options: {
      readonly topK: number;
      readonly tenantId: string;
      readonly version?: PolicyVersion;
    },
  ): readonly ScoredPolicyChunk[] {
    const version = options.version ?? getActivePolicyVersion();
    const rows = this.#db
      .prepare(
        `SELECT policy_id, title, text, source, chunk_index
         FROM tenant_chunks
         WHERE tenant_id = ? AND version = ?
         ORDER BY ord ASC`,
      )
      .all(options.tenantId, version) as {
      policy_id: string;
      title: string;
      text: string;
      source: string;
      chunk_index: number;
    }[];
    const corpus = rows.map((row) => ({
      ...hydrateChunk(row.policy_id, row.title, row.text, row.source, version),
      id: passageIdOf(row.source, row.chunk_index),
    }));
    const queryTokens = [...new Set(tokenize(query))];

    if (queryTokens.length === 0) {
      return corpus.slice(0, options.topK).map((chunk) => ({
        id: chunk.id,
        policyId: chunk.policyId,
        text: chunk.text,
        source: chunk.source,
        score: 0.5,
      }));
    }

    const avgDocLen =
      corpus.reduce((sum, doc) => sum + doc.length, 0) / Math.max(corpus.length, 1);
    const k1 = 1.5;
    const b = 0.75;

    const rawScored = corpus.map((doc, orderIdx) => {
      let rawScore = 0;
      for (const term of queryTokens) {
        const tf = doc.termFrequencies.get(term) ?? 0;
        if (tf === 0) continue;
        const docFreq = corpus.filter((d) => d.termFrequencies.has(term)).length;
        const idf = Math.log(1 + (corpus.length - docFreq + 0.5) / (docFreq + 0.5));
        const numerator = tf * (k1 + 1);
        const denominator = tf + k1 * (1 - b + b * (doc.length / avgDocLen));
        rawScore += idf * (numerator / denominator);
      }
      return { doc, rawScore, orderIdx };
    });

    rawScored.sort((a, bItem) =>
      bItem.rawScore !== a.rawScore
        ? bItem.rawScore - a.rawScore
        : a.orderIdx - bItem.orderIdx,
    );

    const maxScore = Math.max(...rawScored.map((item) => item.rawScore), 1);
    return rawScored.slice(0, options.topK).map(({ doc, rawScore }) => ({
      id: doc.id,
      policyId: doc.policyId,
      text: doc.text,
      source: doc.source,
      score: Math.min(1, Math.max(0.05, Math.round((rawScore / maxScore) * 1000) / 1000)),
    }));
  }
}
