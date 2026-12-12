import { DatabaseSync } from "node:sqlite";
import { Injectable } from "@agboss/core";
import type { SkuDetailsDto } from "../dto/sku-details.dto.js";

const catalogDb = new DatabaseSync(":memory:");
catalogDb.exec(`
  CREATE TABLE catalog_lookups (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT NOT NULL
  );
`);

export function resetCatalogExecutionCount(): void {
  catalogDb.exec("DELETE FROM catalog_lookups");
}

export function getCatalogExecutionCount(): number {
  const row = catalogDb
    .prepare("SELECT COUNT(*) AS cnt FROM catalog_lookups")
    .get() as { cnt: number };
  return row.cnt;
}

@Injectable({ effect: "writes-db" })
export class CatalogInventoryService {
  lookup(sku: string): Promise<SkuDetailsDto> {
    catalogDb.prepare("INSERT INTO catalog_lookups (sku) VALUES (?)").run(sku);
    return Promise.resolve({
      sku,
      title: `Enterprise Rack Module (${sku})`,
      unitPriceUsd: 1250,
      inStockUnits: 14,
    });
  }
}
