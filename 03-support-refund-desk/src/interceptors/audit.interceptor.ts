import { DatabaseSync } from "node:sqlite";
import { ToolInterceptor, type ToolCallResultContext } from "@agboss/core";

export interface AuditedToolCallEntry {
  readonly toolName: string;
  readonly input: unknown;
  readonly output: unknown;
}

const auditDb = new DatabaseSync(":memory:");
auditDb.exec(`
  CREATE TABLE IF NOT EXISTS audit_trail (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_name TEXT NOT NULL,
    input_json TEXT NOT NULL,
    output_json TEXT NOT NULL
  );
`);

export function getAuditTrail(): readonly AuditedToolCallEntry[] {
  const rows = auditDb
    .prepare("SELECT tool_name, input_json, output_json FROM audit_trail ORDER BY seq ASC")
    .all() as { tool_name: string; input_json: string; output_json: string }[];
  return rows.map((row) => ({
    toolName: row.tool_name,
    input: JSON.parse(row.input_json) as unknown,
    output: JSON.parse(row.output_json) as unknown,
  }));
}

export function resetAuditTrail(): void {
  auditDb.exec("DELETE FROM audit_trail;");
}

@ToolInterceptor({
  name: "audit-trail-tool-interceptor",
  description: "Records completed tool executions into the compliance audit log.",
})
export class AuditTrailToolInterceptor {
  afterAnyTool(call: ToolCallResultContext): unknown {
    auditDb
      .prepare(
        "INSERT INTO audit_trail (tool_name, input_json, output_json) VALUES (?, ?, ?)",
      )
      .run(call.tool.name, JSON.stringify(call.input), JSON.stringify(call.output));
    return call.output;
  }
}
