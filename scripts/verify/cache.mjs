import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLogger } from "@package/logger-adapter";

const log = resolveLogger({ source: "@trebired/store" });

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { createMemoryStorageAdapter, createStore } = await import(path.join(rootDir, "dist", "index.js"));

function buildStore(cacheDependsOn) {
  let store = null;
  store = createStore({
      cache: true,
      entities: {
        deployments: { storage: "memory", table: "deployments" },
        publications: {
          cacheDependsOn,
          modes: { view: { enrich: "publications.deployment" } },
          storage: "memory",
          table: "publications",
        },
      },
      enrichers: {
        "publications.deployment": async(record) => {
          const res = await store.entity.read.by("deployments", { id: record.deployment_id }, null, { mode: "raw" });
          return { ...record, deployment_status: res.data ? res.data.status : "" };
        },
      },
      storages: {
        memory: createMemoryStorageAdapter({
            deployments: [{ id: "d1", status: "queued" }],
            publications: [{ deployment_id: "d1", id: "p1" }],
        }),
      },
  });
  return store;
}

async function readStatus(store) {
  const res = await store.entity.read.by("publications", { id: "p1" }, null, { mode: "view" });
  return res.data.deployment_status;
}

async function verifyDependentCacheClears() {
  const store = buildStore(["deployment"]);
  assert.equal(await readStatus(store), "queued");
  await store.entity.write.put("deployments", null, { id: "d1", status: "failed" });
  assert.equal(await readStatus(store), "failed", "a write to a dependency clears the dependent's cached view");
}

async function verifyWithoutDependencyStaysCached() {
  const store = buildStore(undefined);
  assert.equal(await readStatus(store), "queued");
  await store.entity.write.put("deployments", null, { id: "d1", status: "failed" });
  assert.equal(await readStatus(store), "queued", "without cacheDependsOn the cached view is kept");
}

function verifyUnknownDependencyThrows() {
  assert.throws(() => buildStore(["nope"]), /unknown cacheDependsOn entity "nope"/u);
}

await verifyDependentCacheClears();
await verifyWithoutDependencyStaysCached();
verifyUnknownDependencyThrows();
log.info("verify", "dependent cache invalidation verified");
