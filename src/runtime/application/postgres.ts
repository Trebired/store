import { claimConfiguredEnvKeys, envKeyOwner, readConfiguredEnvFile, readProcessEnvValue } from "@trebired/env";
import { toFiniteNumber, toObject, toTrimmedString } from "@trebired/utils";

import type {
  RuntimePostgresIndex,
  StoreRuntimePostgresOptions,
} from "#pq1c0xwc48qu";
import type {
  StoreApplicationEnv,
  StoreApplicationRuntimeOptions,
  StorePostgresIndexMap,
} from "./types.js";

const DEFAULT_POSTGRES_POOL_MAX = 20;
const DEFAULT_POSTGRES_CONNECTION_TIMEOUT_MS = 10_000;
const DEFAULT_POSTGRES_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_POSTGRES_STATEMENT_TIMEOUT_MS = 0;
const DEFAULT_POSTGRES_SLOW_QUERY_MS = 250;

const STORE_ENV_OWNER = "@trebired/store";
const STORE_ENV_KEYS = [
  "DATABASE_URL",
  "DB_SLOW_MS",
  "PGDATABASE",
  "PGHOST",
  "PGPASSWORD",
  "PGPORT",
  "PGPOOL_CONNECTION_TIMEOUT_MS",
  "PGPOOL_IDLE_TIMEOUT_MS",
  "PGPOOL_MAX",
  "PGUSER",
  "PG_STATEMENT_TIMEOUT_MS",
  "STORE_LOG_OPS",
  "STORE_LOG_SQL",
];

function claimStoreEnv(given: StoreApplicationEnv | undefined): StoreApplicationEnv {
  const passed = STORE_ENV_KEYS.filter((key) => toTrimmedString(toObject(given)[key]));
  if (passed.length) {
    throw new Error(`store-env-passed: ${passed.join(", ")} are read by ${STORE_ENV_OWNER} itself. Remove them from the env option.`);
  }
  const reader = claimConfiguredEnvKeys(STORE_ENV_OWNER, STORE_ENV_KEYS);
  return Object.fromEntries(STORE_ENV_KEYS.map((key) => [key, reader.string(key)]));
}

function createApplicationPostgresOptions(
  options: StoreApplicationRuntimeOptions,
): StoreRuntimePostgresOptions | undefined {
  if (options.postgres === false) {
    return undefined;
  }

  const postgres = options.postgres || {};
  const env = claimStoreEnv(options.env);
  return {
    client: postgres.client,
    databaseUrl: postgres.databaseUrl ?? (envText(env, "DATABASE_URL") || databaseUrlFromParts(env)),
    indexes: [
      ...normalizePostgresIndexMap(options.indexMap),
      ...normalizePostgresIndexMap(postgres.indexMap),
      ...(postgres.indexes || []),
    ],
    logOperations: postgres.logOperations ?? envText(env, "STORE_LOG_OPS").trim() === "1",
    logSql: postgres.logSql ?? envText(env, "STORE_LOG_SQL").trim() === "1",
    logger: postgres.logger,
    metrics: postgres.metrics,
    migrations: postgres.migrations,
    pool: {
      connectionTimeoutMs: postgres.pool?.connectionTimeoutMs ?? envNumber(
        env,
        "PGPOOL_CONNECTION_TIMEOUT_MS",
        DEFAULT_POSTGRES_CONNECTION_TIMEOUT_MS,
        0,
      ),
      idleTimeoutMs: postgres.pool?.idleTimeoutMs ?? envNumber(
        env,
        "PGPOOL_IDLE_TIMEOUT_MS",
        DEFAULT_POSTGRES_IDLE_TIMEOUT_MS,
        0,
      ),
      max: postgres.pool?.max ?? envNumber(env, "PGPOOL_MAX", DEFAULT_POSTGRES_POOL_MAX, 1),
      statementTimeoutMs: postgres.pool?.statementTimeoutMs ?? envNumber(
        env,
        "PG_STATEMENT_TIMEOUT_MS",
        DEFAULT_POSTGRES_STATEMENT_TIMEOUT_MS,
        0,
      ),
    },
    resultMode: postgres.resultMode || "envelope",
    schema: postgres.schema || "public",
    slowQueryMs: postgres.slowQueryMs ?? envNumber(env, "DB_SLOW_MS", DEFAULT_POSTGRES_SLOW_QUERY_MS, 0),
  };
}

function normalizePostgresIndexMap(indexMap: StorePostgresIndexMap | null | undefined): RuntimePostgresIndex[] {
  return Object.entries(indexMap || {}).flatMap(([table, indexes]) =>
    indexes.map((index) => ({
          expression: index.expression || index.expr || "",
          method: index.method,
          name: index.name,
          table,
    })).filter((index) => index.expression));
}

function databaseUrlFromParts(env: StoreApplicationEnv): string {
  const host = envText(env, "PGHOST");
  if (!host) return "";
  const url = new URL("postgres://localhost");
  url.hostname = host;
  url.port = envText(env, "PGPORT");
  url.username = encodeURIComponent(envText(env, "PGUSER"));
  url.password = encodeURIComponent(envText(env, "PGPASSWORD"));
  url.pathname = `/${encodeURIComponent(envText(env, "PGDATABASE"))}`;
  return url.toString();
}

function envText(env: StoreApplicationEnv, key: string): string {
  return toTrimmedString(toObject(env)[key]);
}

function envNumber(env: StoreApplicationEnv, key: string, fallback: number, min: number): number {
  const text = envText(env, key);
  if (!text) return fallback;
  const value = toFiniteNumber(text);
  if (value == null) return fallback;
  return Math.max(min, Math.trunc(value));
}

function isStoreDatabaseConfigured(): boolean {
  if (envKeyOwner("DATABASE_URL") === STORE_ENV_OWNER) return true;
  const file = toObject(readConfiguredEnvFile({ required: false }));
  return ["DATABASE_URL", "PGHOST"].some((key) => Boolean(toTrimmedString(readProcessEnvValue(key)) || toTrimmedString(file[key])));
}

export {
  createApplicationPostgresOptions,
  isStoreDatabaseConfigured,
  normalizePostgresIndexMap,
};
