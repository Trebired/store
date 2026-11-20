import pg from "pg";
import { buildStoreLogGroup } from "#3ug859kbex8c";
import { createRuntimeMetricEvent, hashText, summarizeSql } from "#g9gs9g91ma7y";
import { statementKind, validateSqlPolicy } from "./policy.js";
import type {
  SqlContext,
  SqlExecutor,
  SqlParams,
  SqlPolicy,
  SqlQueryOptions,
  SqlQueryResult,
  SqlSession,
  SqlTypeOptions,
} from "./types.js";

const SQL_LOG_GROUP = buildStoreLogGroup("sql");
const DEFAULT_SLOW_QUERY_MS = 250;
const INT8_OID = 20;
const NUMERIC_OID = 1700;

function typeParsers(types: SqlTypeOptions) {
  const numbers = new Set<number>();
  if (types.int8 === "number") numbers.add(INT8_OID);
  if (types.numeric === "number") numbers.add(NUMERIC_OID);
  if (!numbers.size) return undefined;
  return {
    getTypeParser: (oid: number, format?: "binary" | "text") =>
    numbers.has(oid) ? (value: string) => Number(value) : pg.types.getTypeParser(oid, format as any),
  };
}

function logResult(context: SqlContext, text: string, params: SqlParams, label: string | undefined, elapsedMs: number, rows: number) {
  const slow = elapsedMs >= (context.config.slowQueryMs ?? DEFAULT_SLOW_QUERY_MS);
  if (!slow && !context.config.logOperations) return;
  context.logger?.[slow ? "warn" : "info"](SQL_LOG_GROUP, slow ? "slow query completed" : "query completed", {
      elapsed_ms: elapsedMs,
      name: label,
      params_count: params.length,
      row_count: rows,
      sql_hash: hashText(text),
      statement: statementKind(text),
      ...(context.config.logSql ? { sql: summarizeSql(text) } : {}),
  });
}

async function execute<T>(
  context: SqlContext,
  executor: SqlExecutor,
  policy: SqlPolicy,
  text: string,
  params: SqlParams = [],
  options: SqlQueryOptions = {},
): Promise<SqlQueryResult<T>> {
  const operation = validateSqlPolicy(text, params, policy);
  const started = Date.now();
  try {
    const result = await executor.query({ text, types: typeParsers(context.types), values: [...params] });
    const rows = (Array.isArray(result.rows) ? result.rows : []) as T[];
    const rowCount = Number.isFinite(Number(result.rowCount)) ? Number(result.rowCount) : rows.length;
    const elapsedMs = Date.now() - started;
    logResult(context, text, params, options.label, elapsedMs, rowCount);
    void context.config.metrics?.(createRuntimeMetricEvent(elapsedMs, { name: options.label, operation }, true, rowCount));
    return { rowCount, rows };
  } catch (error) {
    const elapsedMs = Date.now() - started;
    context.logger?.error(SQL_LOG_GROUP, "query failed", { elapsed_ms: elapsedMs, error, name: options.label, sql_hash: hashText(text) });
    void context.config.metrics?.(createRuntimeMetricEvent(elapsedMs, { name: options.label, operation }, false, 0));
    throw error;
  }
}

function createSqlSession(context: SqlContext, executor: () => SqlExecutor, policy: SqlPolicy): SqlSession {
  const query = <T > (text: string, params?: SqlParams, options?: SqlQueryOptions) =>
  execute<T>(context, executor(), policy, text, params, options);
  return {
    exec: async(text, params, options) => (await query(text, params, options)).rowCount,
    many: async <T > (text: string, params?: SqlParams, options?: SqlQueryOptions) => (await query<T>(text, params, options)).rows,
    one: async <T > (text: string, params?: SqlParams, options?: SqlQueryOptions) => (await query<T>(text, params, options)).rows[0] ?? null,
    query,
  };
}

export { createSqlSession, execute };
