import { Pool } from "pg";
import type { EntityRegistry, NormalizedStoreLogger, PostgresStoreClient } from "#y31thwq3bdf0";
import { buildStoreLogGroup } from "#3ug859kbex8c";
import type {
  RuntimePostgresClient,
  RuntimePostgresQueryResult,
  RuntimePostgresQueryOptions,
  StoreRuntimePostgres,
  StoreRuntimePostgresOptions,
} from "./types.js";
import {
  quoteIdentifier,
  validatePostgresSchema,
  validateSqlIdentifier,
} from "#zeealawo10hg";
import {
  detectQueryCaller,
  validateRuntimePostgresQuery,
} from "./postgres-safety.js";
import { createStoreSql, type StoreSql } from "./database/index.js";
import {
  createRuntimeMetricEvent,
  hashText,
  runtimeQueryErrorCode,
  sqlStatementKind,
  summarizeSql,
} from "./sql.js";

const DEFAULT_SLOW_QUERY_MS = 250;
const POSTGRES_LOG_GROUP = buildStoreLogGroup("postgres");

function createRuntimePostgres(
  options: StoreRuntimePostgresOptions | undefined,
  entities: EntityRegistry,
  logger: NormalizedStoreLogger | null,
): {
  client: PostgresStoreClient;
  postgres: StoreRuntimePostgres;
  schema: string;
  sql: StoreSql;
} {
  const config = options || {};
  const schema = validatePostgresSchema(config.schema);
  const client = config.client || createPool(config, logger);
  let initPromise: Promise<void>|null = null;
  const postgres = {
    init: () => {
      initPromise = initPromise || initPostgres(client, schema, entities, config, logger);
      return initPromise;
    },
    query: <T = Record < string, unknown >> (sql: string, params: readonly unknown[] = [], queryOptions?: RuntimePostgresQueryOptions) => {
      return runQuery<T>(client, sql, params, queryOptions, config, logger);
    },
  };
  attachPoolErrorLogger(client, logger);
  return {
    client: createStorageClient(client, config, logger),
    postgres,
    schema,
    sql: createStoreSql({ config, logger, pool: client, schema, types: {} }),
  };
}

function createStorageClient(
  client: RuntimePostgresClient,
  config: StoreRuntimePostgresOptions,
  logger: NormalizedStoreLogger | null,
): PostgresStoreClient {
  return {
    query: (sql, params = []) => runQuery(client, sql, params, {
        allowLiterals: true,
        operation: sql.trim().toLowerCase().startsWith("select") ? "read" : "write",
      }, config, logger),
  };
}

function createPool(options: StoreRuntimePostgresOptions, logger: NormalizedStoreLogger | null): RuntimePostgresClient {
  const pool = new Pool({
      connectionString: options.databaseUrl,
      connectionTimeoutMillis: options.pool?.connectionTimeoutMs,
      idleTimeoutMillis: options.pool?.idleTimeoutMs,
      max: options.pool?.max,
      statement_timeout: options.pool?.statementTimeoutMs,
  });
  logger?.info(POSTGRES_LOG_GROUP, "pool created", {
      connection_timeout_ms: options.pool?.connectionTimeoutMs,
      database_url_configured: Boolean(options.databaseUrl),
      idle_timeout_ms: options.pool?.idleTimeoutMs,
      max: options.pool?.max,
      statement_timeout_ms: options.pool?.statementTimeoutMs,
  });
  return pool;
}

async function runQuery<T>(
  client: RuntimePostgresClient,
  sql: string,
  params: readonly unknown[],
  options: RuntimePostgresQueryOptions | undefined,
  config: StoreRuntimePostgresOptions,
  logger: NormalizedStoreLogger | null,
): Promise<RuntimePostgresQueryResult<T>> {
  const invalid = validateQueryResult(sql, params, options);
  if (invalid) {
    return handleQueryError<T>(invalid, config);
  }
  const started = Date.now();
  try {
    const result = await queryClient<T>(client, sql, params, options, config, logger);
    const elapsedMs = Date.now() - started;
    const resultRows = rowCount(result);
    logQuerySuccess(logger, sql, params, elapsedMs, resultRows, options, config);
    void config.metrics?.(createRuntimeMetricEvent(elapsedMs, options, true, resultRows));
    return envelopeSuccess(result, config);
  } catch (error) {
    const elapsedMs = Date.now() - started;
    logger?.error(POSTGRES_LOG_GROUP, "query failed", {
        ...queryLogMetadata(sql, params, elapsedMs, 0, options, config),
        caller: detectQueryCaller(),
        error,
    });
    void config.metrics?.(createRuntimeMetricEvent(elapsedMs, options, false, 0));
    return handleQueryError<T>(error, config);
  }
}

async function queryClient<T>(
  client: RuntimePostgresClient,
  sql: string,
  params: readonly unknown[],
  options: RuntimePostgresQueryOptions | undefined,
  config: StoreRuntimePostgresOptions,
  logger: NormalizedStoreLogger | null,
) {
  if (!client.connect) {
    return client.query<T>(sql, [...params]);
  }
  const waitStarted = Date.now();
  const pooled = await client.connect();
  logPoolWait(client, Date.now() - waitStarted, options, config, logger);
  try {
    return await pooled.query<T>(sql, [...params]);
  } finally {
    pooled.release?.();
  }
}

function envelopeSuccess<T>(
  result: { rows?: T[]; rowCount?: number },
  config: StoreRuntimePostgresOptions,
): RuntimePostgresQueryResult<T> {
  const rows = Array.isArray(result.rows) ? result.rows : [];
  return config.resultMode === "envelope" ? {
    ok: true,
    rowCount: rowCount(result),
    rows,
  } : {
    rowCount: rowCount(result),
    rows,
  };
}

function handleQueryError<T>(error: unknown, config: StoreRuntimePostgresOptions): RuntimePostgresQueryResult<T> {
  if (config.resultMode === "envelope") {
    return {
      error: true,
      error_code: errorCode(error),
      message: error instanceof Error ? error.message : String(error || "Postgres query failed."),
      ok: false,
      rowCount: 0,
      rows: [],
    };
  }
  throw error;
}

async function initPostgres(
  client: RuntimePostgresClient,
  schema: string,
  entities: EntityRegistry,
  options: StoreRuntimePostgresOptions,
  logger: NormalizedStoreLogger | null,
): Promise<void> {
  await runInternal(client, "select 1", [], logger, "Postgres first connection succeeded.");
  await runInternal(client, `create schema if not exists ${quoteIdentifier(schema)}`, [], logger);
  await Promise.all(Object.values(entities)
    .filter((item) => item.storage === "postgres")
    .map((definition) => createEntityTable(client, schema, definition.table, logger)));
  await Promise.all((options.indexes || [])
    .map((index) => createExpressionIndex(client, schema, index.table, index.expression, index.name, index.method || "btree", logger)));
  for (const migrate of options.migrations || []) {
    await migrate({
        query: (sql, params = []) => runQuery(client, sql, params, {
            allowLiterals: true,
            operation: "migration",
          }, options, logger),
        schema,
    });
  }
}

async function createEntityTable(
  client: RuntimePostgresClient,
  schema: string,
  tableInput: string,
  logger: NormalizedStoreLogger | null,
): Promise<void> {
  const table = tableName(schema, tableInput);
  await runInternal(client, `create table if not exists ${table} (id text primary key, record jsonb not null)`, [], logger);
  await runInternal(
    client,
    `create index if not exists ${quoteIdentifier(`${tableInput}_record_gin_idx`)} on ${table} using gin (record)`,
    [],
    logger
  );
}

async function createExpressionIndex(
  client: RuntimePostgresClient,
  schema: string,
  tableInput: string,
  expression: string,
  name: string | undefined,
  method: "btree" | "gin",
  logger: NormalizedStoreLogger | null,
): Promise<void> {
  validateSqlFragment(expression);
  const indexName = name || `${tableInput}_${hashText(expression)}_idx`;
  const sql = `create index if not exists ${quoteIdentifier(indexName)} on ${tableName(schema, tableInput)} using ${method} (${expression})`;
  await runInternal(client, sql, [], logger);
}

async function runInternal(
  client: RuntimePostgresClient,
  sql: string,
  params: readonly unknown[],
  logger: NormalizedStoreLogger | null,
  message?: string,
): Promise<void> {
  await client.query(sql, [...params]);
  if (message) {
    logger?.info(POSTGRES_LOG_GROUP, normalizeLogMessage(message), {});
  }
}

function validateQueryResult(
  sql: string,
  params: readonly unknown[],
  options: RuntimePostgresQueryOptions | undefined,
): Error | null {
  try {
    validateRuntimePostgresQuery(sql, params, options);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function logQuerySuccess(
  logger: NormalizedStoreLogger | null,
  sql: string,
  params: readonly unknown[],
  elapsedMs: number,
  resultRows: number,
  options: RuntimePostgresQueryOptions | undefined,
  config: StoreRuntimePostgresOptions,
): void {
  const slow = elapsedMs >= (config.slowQueryMs ?? DEFAULT_SLOW_QUERY_MS);
  if (!slow && !config.logOperations) {
    return;
  }
  logger?.[slow ? "warn" : "info"](
    POSTGRES_LOG_GROUP,
    slow ? "slow query completed" : "query completed",
    queryLogMetadata(sql, params, elapsedMs, resultRows, options, config),
  );
}

function logPoolWait(
  client: RuntimePostgresClient,
  elapsedMs: number,
  options: RuntimePostgresQueryOptions | undefined,
  config: StoreRuntimePostgresOptions,
  logger: NormalizedStoreLogger | null,
): void {
  if (elapsedMs < 100) {
    return;
  }
  logger?.warn(POSTGRES_LOG_GROUP, "pool wait completed", {
      elapsed_ms: elapsedMs,
      idle: client.idleCount || 0,
      name: options?.name,
      operation: options?.operation,
      total: client.totalCount || 0,
      waiting: client.waitingCount || 0,
  });
  void config.metrics?.(createRuntimeMetricEvent(elapsedMs, options, true, 0));
}

function rowCount(result: { rows?: unknown[]; rowCount?: number }): number {
  return Number.isFinite(Number(result.rowCount)) ? Number(result.rowCount) : result.rows?.length || 0;
}

const errorCode = runtimeQueryErrorCode;

function attachPoolErrorLogger(client: RuntimePostgresClient, logger: NormalizedStoreLogger | null): void {
  client.on?.("error", (error) => {
      logger?.error(POSTGRES_LOG_GROUP, "pool error", {
          error,
      });
  });
}

function queryLogMetadata(
  sql: string,
  params: readonly unknown[],
  elapsedMs: number,
  resultRows: number,
  options: RuntimePostgresQueryOptions | undefined,
  config: StoreRuntimePostgresOptions,
): Record<string, unknown> {
  return {
    elapsed_ms: elapsedMs,
    name: options?.name,
    operation: options?.operation,
    params_count: params.length,
    row_count: resultRows,
    sql_hash: hashText(sql),
    ...(config.logSql ? { sql: summarizeSql(sql) } : {}),
    statement: sqlStatementKind(sql),
  };
}

function normalizeLogMessage(message: string): string {
  return message.replace(/\.+$/u, "").replace(/^Postgres\s+/u, "").replace(/^./u, (value) => value.toLowerCase());
}

function tableName(schema: string, tableInput: string): string {
  const error = validateSqlIdentifier(tableInput);
  if (error) {
    throw new Error(error.message);
  }
  return `${quoteIdentifier(schema)}.${quoteIdentifier(tableInput)}`;
}

function validateSqlFragment(value: string): void {
  try {
    validateRuntimePostgresQuery(`select ${value}`, [], {
        allowLiterals: true,
        operation: "read",
    });
  } catch {
    throw new Error("Postgres index expression is not safe.");
  }
}

export {
  createRuntimePostgres,
};
