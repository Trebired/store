import type { NormalizedStoreLogger } from "#y31thwq3bdf0";
import type { RuntimePostgresClient, StoreRuntimePostgresOptions } from "#pq1c0xwc48qu";

type SqlRow = Record<string, unknown>;
type SqlParams = readonly unknown[];
type SqlPolicy = "app" | "admin" | "driver";

interface SqlQueryOptions {
  label?: string;
}

interface SqlQueryResult<T=SqlRow> {
  rowCount: number;
  rows: T[];
}

interface SqlSession {
  query<T=SqlRow>(text: string, params?: SqlParams, options?: SqlQueryOptions): Promise<SqlQueryResult<T>>;
  many<T=SqlRow>(text: string, params?: SqlParams, options?: SqlQueryOptions): Promise<T[]>;
  one<T=SqlRow>(text: string, params?: SqlParams, options?: SqlQueryOptions): Promise<T|null>;
  exec(text: string, params?: SqlParams, options?: SqlQueryOptions): Promise<number>;
}

interface SqlTypeOptions {
  int8?: "number" | "string";
  numeric?: "number" | "string";
}

interface SqlMigrationStep {
  id: string;
  up: string | readonly string[];
}

interface SqlListenOptions {
  onError?: (error: unknown) => void;
  reconnectMs?: number;
}

interface SqlMigration {
  id: string;
  legacyTable?: string;
  steps: readonly SqlMigrationStep[];
}

interface SqlServer {
  database: string;
  host: string;
  port: number;
  ssl: boolean;
  user: string;
}

interface SqlAttachTarget {
  database: string;
  password: string;
  user: string;
}

interface SqlDriverConnection {
  query<T=SqlRow>(text: string, params?: SqlParams): Promise<SqlQueryResult<T>>;
  release(): void;
}

interface SqlDriverClient {
  connect(): Promise<SqlDriverConnection>;
  query<T=SqlRow>(text: string, params?: SqlParams): Promise<SqlQueryResult<T>>;
}

interface StoreSql extends SqlSession {
  admin<T>(work: (session: SqlSession) => Promise<T>, options?: { database?: "maintenance" | "store" }): Promise<T>;
  attach<T>(target: SqlAttachTarget, work: (session: SqlSession) => Promise<T>): Promise<T>;
  client(): SqlDriverClient;
  listen(channel: string, onMessage: (payload: string) => void, options?: SqlListenOptions): () => void;
  close(): Promise<void>;
  migrate(migration: SqlMigration): Promise<string[]>;
  resetDatabase(): Promise<void>;
  server(): SqlServer;
  transaction<T>(work: (tx: SqlSession) => Promise<T>): Promise<T>;
  with(options: SqlTypeOptions): StoreSql;
}

interface SqlExecutor {
  query(config: { text: string; types?: unknown; values: unknown[] }): Promise<{rowCount?:number|null;rows?:unknown[]}>;
}

interface SqlContext {
  config: StoreRuntimePostgresOptions;
  logger: NormalizedStoreLogger | null;
  pool: RuntimePostgresClient | null;
  schema: string;
  types: SqlTypeOptions;
}

export type {
  SqlAttachTarget,
  SqlContext,
  SqlDriverClient,
  SqlDriverConnection,
  SqlExecutor,
  SqlListenOptions,
  SqlMigration,
  SqlMigrationStep,
  SqlParams,
  SqlPolicy,
  SqlQueryOptions,
  SqlQueryResult,
  SqlRow,
  SqlServer,
  SqlSession,
  SqlTypeOptions,
  StoreSql,
};
