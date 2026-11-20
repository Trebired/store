import { quoteIdentifier } from "#zeealawo10hg";
import { withPooledSession } from "./connections.js";
import type { SqlContext, SqlMigration, SqlSession } from "./types.js";

const MIGRATIONS_TABLE = "store_migrations";

function statementsOf(up: string | readonly string[]): string[] {
  return (typeof up === "string" ? [up] : [...up]).map((statement) => String(statement || "").trim()).filter(Boolean);
}

function validateMigration(migration: SqlMigration): void {
  const id = String(migration && migration.id || "").trim();
  if (!id) throw new Error("store-sql-migration-id-missing");
  const seen = new Set<string>();
  for (const step of migration.steps || []) {
    const stepId = String(step && step.id || "").trim();
    if (!stepId) throw new Error(`store-sql-migration-step-id-missing: ${id}`);
    if (seen.has(stepId)) throw new Error(`store-sql-migration-step-duplicate: ${id}:${stepId}`);
    seen.add(stepId);
  }
}

async function applyStep(session: SqlSession, table: string, key: string, statements: string[]): Promise<void> {
  await session.exec("begin");
  try {
    for (const statement of statements) await session.exec(statement);
    await session.exec(`insert into ${table} (id) values ($1)`, [key]);
    await session.exec("commit");
  } catch (error) {
    await session.exec("rollback").catch (() => undefined);
    throw error;
  }
}

async function adoptLegacySteps(session: SqlSession, table: string, migration: SqlMigration, done: Set<string>): Promise<void> {
  const legacy = String(migration.legacyTable || "").trim();
  if (!legacy) return;
  const found = await session.one<{name:string|null}>("select to_regclass($1)::text as name", [legacy]);
  if (!found?.name) return;
  const listed = new Set((await session.many<{id:string}>(`select id from ${quoteIdentifier(legacy)}`)).map((row) => String(row.id)));
  for (const step of migration.steps) {
    const key = `${migration.id}:${step.id}`;
    if (done.has(key) || !listed.has(step.id)) continue;
    await session.exec(`insert into ${table} (id) values ($1)`, [key]);
    done.add(key);
  }
  await session.exec(`drop table ${quoteIdentifier(legacy)}`);
}

async function runMigration(context: SqlContext, migration: SqlMigration): Promise<string[]> {
  validateMigration(migration);
  const table = `${quoteIdentifier(context.schema)}.${quoteIdentifier(MIGRATIONS_TABLE)}`;
  return await withPooledSession(context, async(session) => {
      await session.exec(`create table if not exists ${table} (id text primary key, applied_at timestamptz not null default now())`);
      await session.query("select pg_advisory_lock(hashtext($1))", [`store-migration:${migration.id}`]);
      try {
        const rows = await session.many<{id:string}>(`select id from ${table} where starts_with(id, $1)`, [`${migration.id}:`]);
        const done = new Set(rows.map((row) => row.id));
        await adoptLegacySteps(session, table, migration, done);
        const applied: string[] = [];
        for (const step of migration.steps) {
          const key = `${migration.id}:${step.id}`;
          if (done.has(key)) continue;
          await applyStep(session, table, key, statementsOf(step.up));
          applied.push(key);
        }
        if (applied.length) context.logger?.info("trebired.store.sql", "migration applied", { migration: migration.id, steps: applied });
        return applied;
      } finally {
        await session.query("select pg_advisory_unlock(hashtext($1))", [`store-migration:${migration.id}`]);
      }
  });
}

export { runMigration };
