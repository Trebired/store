import { quoteIdentifier } from "#zeealawo10hg";
import type { SqlContext, SqlListenOptions } from "./types.js";

const DEFAULT_RECONNECT_MS = 3000;

type ListenConnection = {
  on(event: string, handler: (value: any) => void): void;
  query(text: string): Promise<unknown>;
  release(destroy?: boolean): void;
};

function listenChannel(
  context: SqlContext,
  channel: string,
  onMessage: (payload: string) => void,
  options: SqlListenOptions = {},
): () => void {
  const statement = `listen ${quoteIdentifier(channel)}`;
  let stopped = false;
  let connection: ListenConnection | null = null;
  const drop = () => {
    connection?.release(true);
    connection = null;
  };
  const retry = (error: unknown) => {
    options.onError?.(error);
    context.logger?.warn("trebired.store.sql", "listener lost its connection", { channel, error });
    drop();
    if (!stopped) setTimeout(() => void open(), options.reconnectMs ?? DEFAULT_RECONNECT_MS);
  };
  const open = async() => {
    try {
      if (!context.pool?.connect) throw new Error("store-sql-pool-unavailable: the store has no Postgres connection.");
      const next = await context.pool.connect() as unknown as ListenConnection;
      if (stopped) return next.release(true);
      connection = next;
      next.on("notification", (message) => {
          if (message && message.channel === channel) onMessage(String(message.payload ?? ""));
      });
      next.on("error", retry);
      await next.query(statement);
    } catch (error) {
      retry(error);
    }
  };
  void open();
  return () => {
    stopped = true;
    drop();
  };
}

export { listenChannel };
