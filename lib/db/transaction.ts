import { Pool, type PoolClient } from "@neondatabase/serverless";
import { sql } from "drizzle-orm";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import type { getDb } from "./index.ts";
import * as schema from "./schema.ts";

const timeouts = [
  "SET LOCAL statement_timeout = '10s'",
  "SET LOCAL lock_timeout = '5s'",
  "SET LOCAL idle_in_transaction_session_timeout = '10s'",
];

export async function inTransaction<T>(
  db: ReturnType<typeof getDb>,
  work: (db: NeonDatabase<typeof schema>) => Promise<T>,
  { readOnlySnapshot = false, signal }: { readOnlySnapshot?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  signal?.throwIfAborted();
  const pool = db.$client;
  // In-process Drizzle fixtures already own their connection.
  if (!(pool instanceof Pool)) {
    return db.transaction(async (tx) => {
      for (const timeout of timeouts) await tx.execute(sql.raw(timeout));
      signal?.throwIfAborted();
      return work(tx);
    }, readOnlySnapshot ? { isolationLevel: "repeatable read", accessMode: "read only" } : undefined);
  }

  const checkout = pool.connect();
  let client: PoolClient | undefined;
  const lost = Promise.withResolvers<never>();
  let discard = false;
  function onError(error: unknown) {
    discard = true;
    lost.reject(error instanceof Error ? error : new Error("Database connection lost"));
  }
  function onAbort() {
    discard = true;
    lost.reject(signal?.reason);
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const connection = client = await Promise.race([lost.promise, checkout]);
    connection.on("error", onError);
    return await Promise.race([lost.promise, (async () => {
      await connection.query(readOnlySnapshot ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
      for (const timeout of timeouts) await connection.query(timeout);
      const result = await work(drizzle({ client: connection, schema }));
      await connection.query("COMMIT");
      return result;
    })()]);
  } catch (error) {
    if (client && !discard) {
      try {
        await Promise.race([lost.promise, client.query("ROLLBACK")]);
      } catch {
        discard = true;
      }
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (client) {
      client.release(discard);
      client.removeListener("error", onError);
    } else if (discard) {
      // A timed-out checkout can still receive a client before the pool's own timeout.
      void checkout.then((lateClient) => lateClient.release(), () => {});
    }
  }
}
