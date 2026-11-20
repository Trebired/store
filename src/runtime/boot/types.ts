import type { MaybePromise, StoreContext, StoreRecord, StoreWhere } from "#y31thwq3bdf0";

export interface StoreRuntimeBootOptions {
  fixes?: readonly RuntimeBootFix[];
  rewrites?: RuntimeRewriteRegistry;
  followUps?: RuntimeFollowUpRegistry;
  context?: StoreContext;
  environment?: {
    developerMode?: boolean;
    splitDev?: boolean;
    [key: string]: unknown;
  };
  onResult ? (result: RuntimeBootResult) : MaybePromise<void>;
  awaitFollowUps?: boolean;
  followUpTimeoutMs?: number;
  developerMode?: boolean;
  splitDev?: boolean;
}
export interface RuntimeBootFix {
  entity: string;
  actions: readonly RuntimeBootAction[];
  context?: StoreContext;
}
export interface RuntimeBootAction {
  if?: RuntimeBootCondition;
  if_all?: readonly RuntimeBootCondition[];
  set?: StoreWhere;
  set_if_missing?: StoreWhere;
  unset?: readonly string[];
  rewrite?: string;
  after?: readonly RuntimeFollowUpConfig[];
  run_after_on_match?: boolean;
  skip_in_developer_mode?: boolean;
  skip_in_split_dev?: boolean;
}
export interface RuntimeBootCondition {
  field: string;
  equals?: unknown;
  equals_any?: readonly unknown[];
  gt?: number;
}
export type RuntimeRewriteRegistry =
|Record<string, RuntimeRewrite>
|Record<string, Record<string, RuntimeRewrite>>;
export type RuntimeRewrite = (record: StoreRecord, context: RuntimeBootActionContext) => MaybePromise<StoreRecord>;
export interface RuntimeBootActionContext {
  entity: string;
  context: StoreContext;
  config: RuntimeBootAction;
}
export interface RuntimeFollowUpConfig {
  call: string;
  config?: StoreWhere;
}
export type RuntimeFollowUpRegistry = Record<string, RuntimeFollowUp>;
export type RuntimeFollowUp = (input: {
    call: string;
    entity: string;
    record: StoreRecord;
    config?: StoreWhere;
}) => MaybePromise<void|RuntimeBootFollowUpOutcome>;
export interface RuntimeBootResult {
  changedCount: number;
  entities: Record<string, RuntimeBootEntityResult>;
  queuedFollowUps: RuntimeQueuedFollowUp[];
  followUpCount: number;
  followUpsRunCount: number;
  followUps: RuntimeBootFollowUpOutcome[];
  failures: RuntimeBootFailure[];
  skipped: RuntimeBootSkipped[];
  followUpsSettled: Promise<RuntimeBootResult>;
}
export interface RuntimeBootFollowUpOutcome {
  call: string;
  entity: string;
  recordId?: string;
  skipped: boolean;
  ok: boolean;
  result?: unknown;
  message?: string;
  error_code?: string;
  error?: boolean;
  noop?: boolean;
  status?: number;
  data?: unknown;
  details?: unknown;
  meta?: Record<string, unknown>;
}
export interface RuntimeBootEntityResult {
  scanned: number;
  changed: number;
}
export interface RuntimeQueuedFollowUp {
  entity: string;
  recordId: string;
  record?: StoreRecord;
  call: string;
  config?: StoreWhere;
}
export interface RuntimeBootFailure {
  entity: string;
  id?: string;
  message: string;
}
export interface RuntimeBootSkipped {
  entity: string;
  reason: string;
}
