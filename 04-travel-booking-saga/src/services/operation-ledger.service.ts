import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { OperationLedgerEntry } from "../../../scripts/tooling/assertions/execution-events.js";

export interface LedgerSnapshot {
  readonly nextSeq: number;
  readonly entries: readonly OperationLedgerEntry[];
  readonly resultsByKey: Readonly<Record<string, unknown>>;
  readonly resourceStates: Readonly<Record<string, string>>;
}

const ledgerDb = new DatabaseSync(":memory:");
ledgerDb.exec(`
  CREATE TABLE ledger_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    file_path TEXT
  );
  INSERT INTO ledger_config (id, file_path) VALUES (1, NULL);

  CREATE TABLE ledger_entries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    service TEXT NOT NULL,
    operation TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    deduplicated INTEGER NOT NULL
  );

  CREATE TABLE ledger_results (
    composite_key TEXT PRIMARY KEY,
    result_json TEXT NOT NULL
  );

  CREATE TABLE resource_states (
    composite_resource TEXT PRIMARY KEY,
    state TEXT NOT NULL
  );

  CREATE TABLE fail_cancel_once (
    booking_id TEXT PRIMARY KEY
  );
`);

function currentPersistenceFilePath(): string | undefined {
  const row = ledgerDb
    .prepare("SELECT file_path FROM ledger_config WHERE id = 1")
    .get() as { file_path: string | null } | undefined;
  return row?.file_path ?? undefined;
}

function persistIfNeeded(): void {
  const filePath = currentPersistenceFilePath();
  if (filePath === undefined) {
    return;
  }
  const entries = getOperationLedgerEntries();
  const resultRows = ledgerDb
    .prepare("SELECT composite_key, result_json FROM ledger_results")
    .all() as { composite_key: string; result_json: string }[];
  const stateRows = ledgerDb
    .prepare("SELECT composite_resource, state FROM resource_states")
    .all() as { composite_resource: string; state: string }[];

  const snapshot: LedgerSnapshot = {
    nextSeq: entries.length + 1,
    entries,
    resultsByKey: Object.fromEntries(
      resultRows.map((row) => [
        row.composite_key,
        row.result_json === "__UNDEFINED__" ? undefined : (JSON.parse(row.result_json) as unknown),
      ]),
    ),
    resourceStates: Object.fromEntries(
      stateRows.map((row) => [row.composite_resource, row.state]),
    ),
  };
  writeFileSync(filePath, JSON.stringify(snapshot, null, 2), "utf8");
}

export function configureLedgerFile(filePath: string | undefined): void {
  ledgerDb
    .prepare("UPDATE ledger_config SET file_path = ? WHERE id = 1")
    .run(filePath ?? null);
  if (filePath !== undefined && existsSync(filePath)) {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as LedgerSnapshot;
    ledgerDb.exec(`
      DELETE FROM ledger_entries;
      DELETE FROM sqlite_sequence WHERE name = 'ledger_entries';
      DELETE FROM ledger_results;
      DELETE FROM resource_states;
    `);
    const insertEntry = ledgerDb.prepare(
      `INSERT INTO ledger_entries (seq, service, operation, resource_id, idempotency_key, deduplicated)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const entry of parsed.entries) {
      insertEntry.run(
        entry.seq,
        entry.service,
        entry.operation,
        entry.resourceId,
        entry.idempotencyKey,
        entry.deduplicated ? 1 : 0,
      );
    }
    const insertResult = ledgerDb.prepare(
      "INSERT INTO ledger_results (composite_key, result_json) VALUES (?, ?)",
    );
    for (const [k, v] of Object.entries(parsed.resultsByKey)) {
      insertResult.run(k, v === undefined ? "__UNDEFINED__" : JSON.stringify(v));
    }
    const insertState = ledgerDb.prepare(
      "INSERT INTO resource_states (composite_resource, state) VALUES (?, ?)",
    );
    for (const [k, v] of Object.entries(parsed.resourceStates)) {
      insertState.run(k, v);
    }
  }
}

export function resetOperationLedger(): void {
  ledgerDb.exec(`
    DELETE FROM ledger_entries;
    DELETE FROM sqlite_sequence WHERE name = 'ledger_entries';
    DELETE FROM ledger_results;
    DELETE FROM resource_states;
    DELETE FROM fail_cancel_once;
  `);
  persistIfNeeded();
}

export function injectTransientCancelFailureOnce(bookingId: string): void {
  ledgerDb
    .prepare("INSERT OR IGNORE INTO fail_cancel_once (booking_id) VALUES (?)")
    .run(bookingId);
}

export function shouldFailCancelOnce(bookingId: string): boolean {
  const existing = ledgerDb
    .prepare("SELECT booking_id FROM fail_cancel_once WHERE booking_id = ?")
    .get(bookingId) as { booking_id: string } | undefined;
  if (existing !== undefined) {
    ledgerDb.prepare("DELETE FROM fail_cancel_once WHERE booking_id = ?").run(bookingId);
    return true;
  }
  return false;
}

export function recordIdempotentOperation<T>(params: {
  readonly service: string;
  readonly operation: OperationLedgerEntry["operation"];
  readonly resourceId: string;
  readonly idempotencyKey: string;
  readonly nextResourceState: string;
  readonly computeResult: () => T;
}): T {
  const compositeKey = `${params.service}:${params.operation}:${params.idempotencyKey}`;
  const existing = ledgerDb
    .prepare("SELECT result_json FROM ledger_results WHERE composite_key = ?")
    .get(compositeKey) as { result_json: string } | undefined;

  if (existing !== undefined) {
    ledgerDb
      .prepare(
        `INSERT INTO ledger_entries (service, operation, resource_id, idempotency_key, deduplicated)
         VALUES (?, ?, ?, ?, 1)`,
      )
      .run(params.service, params.operation, params.resourceId, params.idempotencyKey);
    persistIfNeeded();
    return (
      existing.result_json === "__UNDEFINED__"
        ? undefined
        : (JSON.parse(existing.result_json) as unknown)
    ) as T;
  }

  const computed = params.computeResult();
  ledgerDb
    .prepare("INSERT INTO ledger_results (composite_key, result_json) VALUES (?, ?)")
    .run(compositeKey, computed === undefined ? "__UNDEFINED__" : JSON.stringify(computed));
  ledgerDb
    .prepare(
      `INSERT INTO resource_states (composite_resource, state) VALUES (?, ?)
       ON CONFLICT(composite_resource) DO UPDATE SET state = excluded.state`,
    )
    .run(`${params.service}:${params.resourceId}`, params.nextResourceState);
  ledgerDb
    .prepare(
      `INSERT INTO ledger_entries (service, operation, resource_id, idempotency_key, deduplicated)
       VALUES (?, ?, ?, ?, 0)`,
    )
    .run(params.service, params.operation, params.resourceId, params.idempotencyKey);
  persistIfNeeded();
  return computed;
}

export function getOperationLedgerEntries(): readonly OperationLedgerEntry[] {
  const rows = ledgerDb
    .prepare(
      `SELECT seq, service, operation, resource_id, idempotency_key, deduplicated
       FROM ledger_entries ORDER BY seq ASC`,
    )
    .all() as {
    seq: number;
    service: string;
    operation: OperationLedgerEntry["operation"];
    resource_id: string;
    idempotency_key: string;
    deduplicated: number;
  }[];
  return rows.map((row) => ({
    seq: row.seq,
    service: row.service,
    operation: row.operation,
    resourceId: row.resource_id,
    idempotencyKey: row.idempotency_key,
    deduplicated: row.deduplicated === 1,
  }));
}

export function getResourceState(
  service: string,
  resourceId: string,
): string | undefined {
  const row = ledgerDb
    .prepare("SELECT state FROM resource_states WHERE composite_resource = ?")
    .get(`${service}:${resourceId}`) as { state: string } | undefined;
  return row?.state;
}
