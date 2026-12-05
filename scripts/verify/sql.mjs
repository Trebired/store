import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLogger } from "@package/logger-adapter";

const log = resolveLogger({ source: "@trebired/store" });
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const store = await import(path.join(rootDir, "dist", "index.js"));
const env = await import("@trebired/env");
const testUrl = String(process.env.TEST_DATABASE_URL || "").trim();

async function verifyQueriesAndPolicy(sql) {
  assert.deepEqual(await sql.one("select $1::int as value", [7]), { value: 7 }, "one returns the first row");
  assert.equal((await sql.many("select generate_series(1, $1::int) as n", [3])).length, 3, "many returns every row");
  assert.equal(typeof(await sql.with({ int8: "number" }).one("select count(*) as total from generate_series(1, $1::int)", [2])).total, "number",
  "with({ int8: number }) parses bigint counts as numbers");
  assert.equal(typeof(await sql.with({ numeric: "number" }).one("select $1::numeric as amount", ["12.50"])).amount, "number",
  "with({ numeric: number }) parses numeric columns as numbers");
  await assert.rejects(sql.query("create table nope (id int)"), store.SqlPolicyError, "DDL is refused through sql.query");
  await assert.rejects(sql.query("select 'literal'"), store.SqlPolicyError, "inline literals are refused");
  await assert.rejects(sql.query("select 1; select 2"), store.SqlPolicyError, "multiple statements are refused");
  await assert.rejects(sql.query("begin"), store.SqlPolicyError, "transaction control is refused; sql.transaction owns it");
}

async function verifyMigrationsAndTransactions(sql) {
  const migration = { id: "verify", steps: [{ id: "1", up: "create table verify_items (id int primary key, label text not null)" }] };
  assert.deepEqual(await sql.migrate(migration), ["verify:1"], "a new step applies");
  assert.deepEqual(await sql.migrate(migration), [], "an applied step does not run again");
  await sql.transaction(async(tx) => {
      await tx.exec("insert into verify_items (id, label) values ($1, $2)", [1, "kept"]);
  });
  await assert.rejects(sql.transaction(async(tx) => {
        await tx.exec("insert into verify_items (id, label) values ($1, $2)", [2, "rolled back"]);
        throw new Error("abort");
    }), /abort/u);
  assert.deepEqual((await sql.many("select id from verify_items order by id")).map((row) => row.id), [1], "a failed transaction rolls back");
  const driver = sql.client();
  const connection = await driver.connect();
  await connection.query("create table if not exists verify_driver (id int)");
  connection.release();
  assert.equal((await driver.query("select count(*)::int as total from verify_driver")).rows[0].total, 0, "the package client runs its own schema");
}

async function verifyListenAndLegacy(sql) {
  const received = new Promise((resolve) => {
      const stop = sql.listen("verify_events", (payload) => {
          stop();
          resolve(payload);
      });
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await sql.one("select pg_notify($1, $2)", ["verify_events", "hello"]);
  assert.equal(await received, "hello", "listen delivers a notification on its channel");
  await sql.admin(async(session) => {
      await session.exec("create table legacy_tracking (id text primary key)");
      await session.exec("insert into legacy_tracking (id) values ('a')");
      await session.exec("create table verify_legacy (x int)");
  });
  const legacy = {
    id: "legacy",
    legacyTable: "legacy_tracking",
    steps: [{ id: "a", up: "create table verify_legacy (x int)" }, { id: "b", up: "alter table verify_legacy add column y int" }],
  };
  assert.deepEqual(await sql.migrate(legacy), ["legacy:b"], "a step listed in the legacy table is adopted, not run again");
  assert.equal((await sql.one("select to_regclass($1)::text as name", ["legacy_tracking"])).name, null, "the legacy table is dropped");
}

async function verifyAdminAndAttach(sql) {
  const server = sql.server();
  assert.equal(typeof server.host, "string");
  assert.equal(server.port > 0, true);
  assert.equal("password"in server, false, "server() never returns the password");
  const name = `store_verify_attach_${Date.now()}`;
  await sql.admin(async(session) => {
      await session.exec(`create database ${name}`);
    }, { database: "maintenance" });
  const target = { database: name, password: new URL(testUrl).password, user: server.user };
  const value = await sql.attach(target, (session) => session.one("select current_database() as db"));
  assert.equal(value.db, name, "attach opens a session on another database");
  await sql.admin(async(session) => {
      await session.exec(`drop database ${name}`);
    }, { database: "maintenance" });
}

function verifyEnvClaim() {
  process.env.DATABASE_URL = testUrl;
  const runtime = store.createStoreApplicationRuntime({ entities: {} });
  assert.equal(typeof runtime.sql.query, "function", "the application runtime exposes sql");
  assert.equal(runtime.postgres, undefined, "the raw postgres handle is gone");
  assert.equal(process.env.DATABASE_URL, undefined, "the store takes DATABASE_URL out of process.env");
  assert.equal(store.isStoreDatabaseConfigured(), true, "tooling can ask whether the store has a database without reading it");
  assert.throws(() => env.readProcessEnvValue("DATABASE_URL"), env.EnvKeyClaimedError, "nothing else can read the database URL");
  assert.throws(() => store.createStoreApplicationRuntime({ entities: {}, env: { DATABASE_URL: "x" } }), /store-env-passed/u,
  "an app cannot hand the store its database settings");
  return runtime;
}

async function verifySqliteClient() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-sqlite-"));
  const runtime = store.createStoreApplicationRuntime({ entities: {}, postgres: false, sqlite: { path: path.join(dir, "tasks.sqlite") } });
  const client = await runtime.sqlite.client();
  client.exec("create table items (id integer primary key, label text)");
  client.prepare("insert into items (label) values (?)").run("kept");
  assert.deepEqual(client.prepare("select label from items").all(), [{ label: "kept" }], "the store's SQLite client reads and writes synchronously");
  client.close();
  fs.rmSync(dir, { force: true, recursive: true });
}

async function verifyStorageContext() {
  const { applyStorageContext } = await import(path.join(rootDir, "dist", "storage", "json.js"));
  const entity = { definition: { context: ["app_id"] } };
  const record = { app_id: "a1", id: "p1", name: "web" };
  assert.equal(applyStorageContext(record, entity, {}).app_id, "a1", "a write without the context field keeps the record's own value");
  assert.equal(applyStorageContext(record, entity, { app_id: "a2" }).app_id, "a2", "a write with the context field sets it");
  assert.equal(applyStorageContext({ id: "p2" }, entity, { app_id: "a3" }).app_id, "a3", "a new record takes the context field");
  const { applyRequiredContext } = await import(path.join(rootDir, "dist", "core", "validation.js"));
  assert.equal(applyRequiredContext(record, entity.definition, {}).app_id, "a1", "the write layer keeps the record's own context value");
  assert.equal(applyRequiredContext(record, entity.definition, { app_id: "a2" }).app_id, "a2", "the write layer sets a given context value");
}

async function main() {
  await verifySqliteClient();
  await verifyStorageContext();
  if (!testUrl) {
    log.warn("verify.sql", "TEST_DATABASE_URL is not set; skipped the SQL verification.");
    return;
  }
  const runtime = verifyEnvClaim();
  await verifyQueriesAndPolicy(runtime.sql);
  await verifyMigrationsAndTransactions(runtime.sql);
  await verifyListenAndLegacy(runtime.sql);
  await verifyAdminAndAttach(runtime.sql);
  await runtime.sql.resetDatabase();
  await runtime.sql.close();
  log.info("verify.sql", "SQL verification succeeded.");
}

await main();
process.exit(0);
