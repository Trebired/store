import { readServer, resetStoreDatabase, runAdmin, runAttached } from "./connections.js";
import { listenChannel } from "./listen.js";
import { runMigration } from "./migrate.js";
import { createSqlSession } from "./session.js";
import type { SqlContext, SqlDriverClient, SqlSession, SqlTypeOptions, StoreSql } from "./types.js";

function requirePool(context: SqlContext) {
  const pool = context.pool;
  if (!pool || !pool.connect) throw new Error("store-sql-pool-unavailable: the store has no Postgres connection.");
  return pool as Required<Pick<NonNullable<SqlContext["pool"]>, "connect"|"query">>;
}

async function runTransaction<T>(context: SqlContext, work: (tx: SqlSession) => Promise<T>): Promise<T> {
  const connection = await requirePool(context).connect();
  const control = createSqlSession(context, () => connection as any, "admin");
  try {
    await control.exec("begin");
    const result = await work(createSqlSession(context, () => connection as any, "app"));
    await control.exec("commit");
    return result;
  } catch (error) {
    await control.exec("rollback").catch (() => undefined);
    throw error;
  } finally {
    connection.release?.();
  }
}

function createDriverClient(context: SqlContext): SqlDriverClient {
  const pooled = createSqlSession(context, () => requirePool(context) as any, "driver");
  return {
    connect: async() => {
      const connection = await requirePool(context).connect();
      const session = createSqlSession(context, () => connection as any, "driver");
      return { query: session.query, release: () => connection.release?.() };
    },
    query: pooled.query,
  };
}

function createStoreSql(context: SqlContext): StoreSql {
  const session = createSqlSession(context, () => requirePool(context) as any, "app");
  return {
    ...session,
    admin: (work, options) => runAdmin(context, work, options && options.database),
    attach: (target, work) => runAttached(context, target, work),
    client: () => createDriverClient(context),
    close: async() => {
      const pool = context.pool as { end?: () => Promise<void>; ended?: boolean } | null;
      if (pool && !pool.ended) await pool.end?.();
    },
    listen: (channel, onMessage, options) => listenChannel(context, channel, onMessage, options),
    migrate: (migration) => runMigration(context, migration),
    resetDatabase: () => resetStoreDatabase(context),
    server: () => readServer(context),
    transaction: (work) => runTransaction(context, work),
    with: (types: SqlTypeOptions) => createStoreSql({ ...context, types: { ...context.types, ...types } }),
  };
}

export { createStoreSql };
export type *from "./types.js";
