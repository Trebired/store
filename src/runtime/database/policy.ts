import { validateRuntimePostgresQuery } from "#qcbwdtdi8gun";
import type { SqlParams, SqlPolicy } from "./types.js";

const READ_STATEMENTS = new Set(["select", "with", "values", "table", "explain", "show"]);
const WRITE_STATEMENTS = new Set(["insert", "update", "delete", "merge"]);

class SqlPolicyError extends Error {
  readonly code = "store-sql-policy";

  constructor(message: string) {
    super(message);
    this.name = "SqlPolicyError";
  }
}

function statementKind(text: string): string {
  return text.trim().replace(/^\(+/u, "").split(/\s+/u)[0]?.toLowerCase() || "";
}

function appOperation(text: string): "read" | "write" {
  const kind = statementKind(text);
  if (READ_STATEMENTS.has(kind)) return "read";
  if (WRITE_STATEMENTS.has(kind)) return "write";
  throw new SqlPolicyError(`"${kind}" statements run through sql.migrate or sql.admin, not sql.query.`);
}

function validateSqlPolicy(text: string, params: SqlParams, policy: SqlPolicy): "admin" | "driver" | "read" | "write" {
  if (!text.trim()) throw new SqlPolicyError("SQL text cannot be empty.");
  if (policy !== "app") return policy;
  const operation = appOperation(text);
  try {
    validateRuntimePostgresQuery(text, params, { operation });
  } catch (error) {
    throw new SqlPolicyError(error instanceof Error ? error.message : String(error));
  }
  return operation;
}

export { SqlPolicyError, statementKind, validateSqlPolicy };
