import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLogger } from "@package/logger-adapter";

const log = resolveLogger({ source: "@trebired/store" });
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { createBootRunner } = await import(path.join(rootDir, "dist", "runtime", "boot.js"));

const rows = [{ id: "a", status: "running" }];
const fakeStore = {
  entity: {
    read: { all: async() => ({ data: rows, ok: true }) },
    write: { put: async() => ({ ok: true }) },
  },
};
const fixes = [{
    actions: [{ after: [{ call: "slow" }], if: { equals: "running", field: "status" }, run_after_on_match: true }],
    entity: "processes",
}];
const never = () => new Promise(() => undefined);

async function verifyBootDoesNotWaitForFollowUps() {
  let reported = null;
  const run = createBootRunner(fakeStore, {
      followUpTimeoutMs: 100,
      followUps: { slow: never },
      fixes,
      onResult: (result) => {
        reported = result;
      },
  });
  const started = Date.now();
  const result = await run();
  assert.ok(Date.now() - started < 50, "boot resolves without waiting for a follow-up that never finishes");
  assert.equal(result.followUpCount, 1, "the follow-up is queued");
  assert.equal(reported, null, "onResult waits for the follow-ups");
  const settled = await result.followUpsSettled;
  assert.equal(settled.followUps[0].skipped, false, "a timed-out follow-up is recorded as failed, not skipped");
  assert.match(settled.failures[0].message, /timed out after 100 ms/u, "the failure names the timeout");
  assert.equal(reported, settled, "onResult receives the settled result");
}

async function verifyAwaitFollowUps() {
  const calls = [];
  const run = createBootRunner(fakeStore, {
      awaitFollowUps: true,
      followUps: { slow: async() => calls.push("done") },
      fixes,
  });
  const result = await run();
  assert.deepEqual(calls, ["done"], "awaitFollowUps resolves boot after the follow-ups");
  assert.equal(result.followUpsRunCount, 1, "the run count is final when boot resolves");
}

async function verifyUndefinedFieldsAreNotChanges() {
  const writes = [];
  const store = {
    entity: {
      read: { all: async() => ({ data: [{ id: "d", status: "stopped" }], ok: true }) },
      write: { put: async(_entity, _context, record) => {
          writes.push(record);
          return { ok: true };
        } },
    },
  };
  const run = createBootRunner(store, {
      fixes: [{ actions: [{ rewrite: "normalize" }], entity: "deployments" }],
      rewrites: { normalize: (record) => ({ ...record, started_by: undefined }) },
  });
  const result = await run();
  assert.equal(result.changedCount, 0, "a rewrite that only adds undefined fields changes nothing");
  assert.equal(writes.length, 0, "an unchanged record is not written");
}

await verifyBootDoesNotWaitForFollowUps();
await verifyUndefinedFieldsAreNotChanges();
await verifyAwaitFollowUps();
log.info("verify", "boot follow-ups verified");
