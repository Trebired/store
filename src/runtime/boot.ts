import type { Store } from "#y31thwq3bdf0";
import {
  BOOT_FOLLOW_UP_DISPATCH,
  bootFollowUpFailed,
  bootFollowUpSkipped,
  bootFollowUpSucceeded,
} from "./boot/followups.js";
import {
  getPath,
  stableStringify,
} from "#yfg488ybfy5n";
import type {
  RuntimeBootAction,
  RuntimeBootCondition,
  RuntimeBootFailure,
  RuntimeBootFollowUpOutcome,
  RuntimeBootFix,
  RuntimeBootResult,
  RuntimeFollowUp,
  RuntimeFollowUpConfig,
  RuntimeQueuedFollowUp,
  RuntimeRewrite,
  RuntimeRewriteRegistry,
  StoreRuntimeBootOptions,
} from "./types.js";
import type { StoreContext, StoreRecord } from "#y31thwq3bdf0";

const DEFAULT_FOLLOW_UP_TIMEOUT_MS = 120_000;

function createBootRunner(store: Pick<Store, "entity">, options: StoreRuntimeBootOptions = {}) {
  return async(): Promise<RuntimeBootResult> => {
    const result = emptyResult();
    for (const fix of options.fixes || []) {
      await runFix(store, fix, options, result);
    }
    result.followUpCount = result.queuedFollowUps.length;
    result.followUpsSettled = settleFollowUps(options, result);
    if (options.awaitFollowUps) await result.followUpsSettled;
    else result.followUpsSettled.catch (() => undefined);
    return result;
  };
}

async function settleFollowUps(options: StoreRuntimeBootOptions, result: RuntimeBootResult): Promise<RuntimeBootResult> {
  await runFollowUps(options, result);
  result.followUpsRunCount = result.followUps.filter((outcome) => !outcome.skipped).length;
  await options.onResult?.(result);
  return result;
}

function withFollowUpTimeout<T>(work: Promise<T>, timeoutMs: number, call: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>|undefined;
  const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Boot follow-up "${call}" timed out after ${timeoutMs} ms.`)), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

async function runFix(
  store: Pick<Store, "entity">,
  fix: RuntimeBootFix,
  options: StoreRuntimeBootOptions,
  result: RuntimeBootResult,
): Promise<void> {
  const context = {
    now_iso: new Date().toISOString(),
    ...(options.context || {}),
    ...(fix.context || {}),
  };
  const rows = await store.entity.read.all(fix.entity, context, {
      mode: "raw",
      scope: "all",
  });
  if (!rows.ok) {
    result.failures.push({
        entity: fix.entity,
        message: rows.message,
    });
    return;
  }

  result.entities[fix.entity] = result.entities[fix.entity] || {
    changed: 0,
    scanned: 0,
  };
  for (const row of rows.data || []) {
    await runActions(store, fix, row, context, options, result);
  }
}

async function runActions(
  store: Pick<Store, "entity">,
  fix: RuntimeBootFix,
  row: StoreRecord,
  context: StoreContext,
  options: StoreRuntimeBootOptions,
  result: RuntimeBootResult,
): Promise<void> {
  let current = row;
  let changed = false;
  if (!current.id) {
    result.failures.push({
        entity: fix.entity,
        message: "Store boot record is missing an id.",
    });
    return;
  }
  result.entities[fix.entity].scanned += 1;
  for (const action of fix.actions) {
    const skip = skipReason(action, options);
    if (skip) {
      result.skipped.push({
          entity: fix.entity,
          reason: skip,
      });
      continue;
    }
    if (!matchesAction(current, action)) {
      continue;
    }

    const next = await applyAction(current, action, fix.entity, context, options.rewrites);
    changed = changed || stableStringify(next) !== stableStringify(current);
    current = next;
    if (action.run_after_on_match) {
      queueFollowUps(result, fix.entity, current, action.after || []);
    }
  }

  if (changed) {
    const saved = await store.entity.write.put(fix.entity, context, current, {
        scope: "all",
    });
    if (saved.ok) {
      result.changedCount += 1;
      result.entities[fix.entity].changed += 1;
    } else {
      result.failures.push({
          entity: fix.entity,
          id: current.id,
          message: saved.message,
      });
    }
  }
}

async function applyAction(
  row: StoreRecord,
  action: RuntimeBootAction,
  entity: string,
  context: StoreContext,
  rewrites?: RuntimeRewriteRegistry,
): Promise<StoreRecord> {
  let next = structuredClone(row);
  if (action.rewrite) {
    next = await resolveRewrite(rewrites, entity, action.rewrite)?.(next, {
        config: action,
        context,
        entity,
    }) ?? next;
  }
  for (const [field, value] of Object.entries(action.set || {})) {
    setPath(next, field, resolveValue(value, context));
  }
  for (const [field, value] of Object.entries(action.set_if_missing || {})) {
    if (getPath(next, field) === undefined) {
      setPath(next, field, resolveValue(value, context));
    }
  }
  for (const field of action.unset || []) {
    unsetPath(next, field);
  }
  return next;
}

function matchesAction(row: StoreRecord, action: RuntimeBootAction): boolean {
  if (action.if &&!matchesCondition(row, action.if)) {
    return false;
  }
  if (action.if_all?.some((condition) => !matchesCondition(row, condition))) {
    return false;
  }
  return true;
}

function matchesCondition(row: StoreRecord, condition: RuntimeBootCondition): boolean {
  const value = getPath(row, condition.field);
  if ("equals"in condition && value !== condition.equals) {
    return false;
  }
  if (condition.equals_any && !condition.equals_any.some((item) => String(item) === String(value))) {
    return false;
  }
  if (condition.gt !== undefined && !(Number(value) > condition.gt)) {
    return false;
  }
  return true;
}

function resolveRewrite(
  rewrites: RuntimeRewriteRegistry | undefined,
  entity: string,
  name: string,
): RuntimeRewrite | undefined {
  const direct = rewrites?.[name as keyof RuntimeRewriteRegistry];
  if (typeof direct === "function") {
    return direct;
  }
  const scoped = rewrites?.[entity as keyof RuntimeRewriteRegistry];
  return typeof scoped === "object" ? scoped[name] : undefined;
}

async function runFollowUps(options: StoreRuntimeBootOptions, result: RuntimeBootResult): Promise<void> {
  for (const queued of result.queuedFollowUps) {
    const handler = resolveFollowUp(options, queued.call);
    try {
      if (!handler) {
        result.followUps.push(bootFollowUpSkipped(queued.call, queued.entity, {
              message: "Boot follow-up call is not registered.",
              recordId: queued.recordId,
        }));
        continue;
      }
      const outcome = await withFollowUpTimeout(Promise.resolve(handler({
              call: queued.call,
              config: queued.config,
              entity: queued.entity,
              record: queued.record || {
                id: queued.recordId,
              },
        })), options.followUpTimeoutMs ?? DEFAULT_FOLLOW_UP_TIMEOUT_MS, queued.call);
      result.followUps.push(normalizeFollowUpOutcome(outcome, queued));
    } catch (error) {
      result.followUps.push(bootFollowUpFailed(queued.call, queued.entity, error, queued.recordId));
      result.failures.push({
          entity: queued.entity,
          id: queued.recordId,
          message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function resolveFollowUp(options: StoreRuntimeBootOptions, call: string): RuntimeFollowUp | undefined {
  const registry = options.followUps as(StoreRuntimeBootOptions["followUps"]& {
      [BOOT_FOLLOW_UP_DISPATCH]?: RuntimeFollowUp;
  }) | undefined;
  return registry?.[call] || registry?.[BOOT_FOLLOW_UP_DISPATCH];
}

function normalizeFollowUpOutcome(
  outcome: void |RuntimeBootFollowUpOutcome,
  queued: RuntimeQueuedFollowUp,
): RuntimeBootFollowUpOutcome {
  if (outcome && typeof outcome === "object" && "skipped"in outcome) {
    return {
      recordId: queued.recordId,
      ...outcome,
    };
  }
  return bootFollowUpSucceeded(queued.call, queued.entity, undefined, queued.recordId);
}

function queueFollowUps(
  result: RuntimeBootResult,
  entity: string,
  row: StoreRecord,
  followUps: readonly RuntimeFollowUpConfig[],
): void {
  for (const config of followUps) {
    result.queuedFollowUps.push({
        call: config.call,
        config: config.config,
        entity,
        record: structuredClone(row),
        recordId: row.id,
    });
  }
}

function skipReason(action: RuntimeBootAction, options: StoreRuntimeBootOptions): string | null {
  if (action.skip_in_developer_mode && options.developerMode) {
    return "developer-mode";
  }
  if (action.skip_in_developer_mode && options.environment?.developerMode) {
    return "developer-mode";
  }
  if (action.skip_in_split_dev && (options.splitDev || options.environment?.splitDev)) {
    return "split-dev";
  }
  return null;
}

function resolveValue(value: unknown, context: StoreContext): unknown {
  if (value && typeof value === "object" && !Array.isArray(value) && "ctx"in value) {
    return context[String((value as { ctx: unknown }).ctx)] ?? "";
  }
  return value;
}

function setPath(row: StoreRecord, path: string, value: unknown): void {
  const parts = path.split(".");
  const key = parts.pop();
  const parent = ensureParent(row, parts);
  if (key) {
    parent[key] = value;
  }
}

function unsetPath(row: StoreRecord, path: string): void {
  const parts = path.split(".");
  const key = parts.pop();
  const parent = ensureParent(row, parts);
  if (key) {
    delete parent[key];
  }
}

function ensureParent(row: StoreRecord, parts: string[]): Record<string, unknown> {
  let current = row;
  for (const part of parts) {
    if (!current[part] || typeof current[part] !== "object") {
      current[part] = {};
    }
    current = current[part] as StoreRecord;
  }
  return current;
}

function emptyResult(): RuntimeBootResult {
  return {
    changedCount: 0,
    entities: {},
    failures: [] as RuntimeBootFailure[],
    followUpCount: 0,
    followUps: [],
    followUpsRunCount: 0,
    followUpsSettled: Promise.resolve(null as unknown as RuntimeBootResult),
    queuedFollowUps: [] as RuntimeQueuedFollowUp[],
    skipped: [],
  };
}

export {
  createBootRunner,
};
