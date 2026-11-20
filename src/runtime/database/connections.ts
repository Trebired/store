import pg from "pg";
import { quoteIdentifier } from "#zeealawo10hg";
import { createSqlSession } from "./session.js";
import type { SqlAttachTarget, SqlContext, SqlServer, SqlSession } from "./types.js";

function storeDatabaseUrl(context: SqlContext): URL {
  const raw = String(context.config.databaseUrl || "").trim();
  if (!raw) throw new Error("store-database-url-unavailable: the store was created without a database URL.");
  return new URL(raw);
}

function readServer(context: SqlContext): SqlServer {
  const url = storeDatabaseUrl(context);
  const sslMode = String(url.searchParams.get("sslmode") || "").toLowerCase();
  return {
    database: decodeURIComponent(url.pathname.replace(/^\/+/u, "")),
    host: url.hostname,
    port: Number(url.port) || 5432,
    ssl: Boolean(sslMode && sslMode !== "disable") || url.searchParams.get("ssl") === "true",
    user: decodeURIComponent(url.username),
  };
}

function maintenanceUrl(context: SqlContext): string {
  const url = storeDatabaseUrl(context);
  const database = decodeURIComponent(url.pathname.replace(/^\/+/u, ""));
  url.pathname = `/${database === "postgres" ? "template1" : "postgres"}`;
  return url.toString();
}

function attachUrl(context: SqlContext, target: SqlAttachTarget): string {
  const database = String(target.database || "").trim();
  const user = String(target.user || "").trim();
  if (!database || !user) throw new Error("store-sql-attach-target-incomplete");
  const url = storeDatabaseUrl(context);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(String(target.password || ""));
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
}

async function withDedicatedClient<T>(context: SqlContext, connectionString: string, work: (session: SqlSession) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await work(createSqlSession(context, () => client, "admin"));
  } finally {
    await client.end().catch (() => undefined);
  }
}

async function withPooledSession<T>(context: SqlContext, work: (session: SqlSession) => Promise<T>): Promise<T> {
  const pool = context.pool;
  if (!pool || !pool.connect) throw new Error("store-sql-pool-unavailable");
  const connection = await pool.connect();
  try {
    return await work(createSqlSession(context, () => connection as any, "admin"));
  } finally {
    connection.release?.();
  }
}

function runAdmin<T>(context: SqlContext, work: (session: SqlSession) => Promise<T>, database: "maintenance" | "store" = "store") {
  return database === "maintenance" ? withDedicatedClient(context, maintenanceUrl(context), work) : withPooledSession(context, work);
}

function runAttached<T>(context: SqlContext, target: SqlAttachTarget, work: (session: SqlSession) => Promise<T>) {
  return withDedicatedClient(context, attachUrl(context, target), work);
}

async function resetStoreDatabase(context: SqlContext): Promise<void> {
  const server = readServer(context);
  await (context.pool as { end?: () => Promise<void> } | null)?.end?.().catch (() => undefined);
  await withDedicatedClient(context, maintenanceUrl(context), async(session) => {
      await session.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()", [server.database]);
      await session.exec(`drop database if exists ${quoteIdentifier(server.database)}`);
      await session.exec(`create database ${quoteIdentifier(server.database)}${server.user ? ` owner ${quoteIdentifier(server.user)}` : ""}`);
  });
  context.logger?.warn("trebired.store.sql", "store database reset", { database: server.database });
}

export { readServer, resetStoreDatabase, runAdmin, runAttached, withPooledSession };
