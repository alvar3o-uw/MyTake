import { Pool } from "@neondatabase/serverless";
import { sql } from "drizzle-orm";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import type { getDb } from "./index";
import * as schema from "./schema";

const timeouts = [
  "SET LOCAL statement_timeout = '10s'",
  "SET LOCAL lock_timeout = '5s'",
  "SET LOCAL idle_in_transaction_session_timeout = '10s'",
];

export async function inTransaction<T>(
  db: ReturnType<typeof getDb>,
  work: (db: NeonDatabase<typeof schema>) => Promise<T>,
  readOnlySnapshot = false,
): Promise<T> {
  const pool = db.$client;
  // In-process Drizzle fixtures already own their connection.
  if (!(pool instanceof Pool)) {
    return db.transaction(async (tx) => {
      for (const timeout of timeouts) await tx.execute(sql.raw(timeout));
      return work(tx);
    }, readOnlySnapshot ? { isolationLevel: "repeatable read", accessMode: "read only" } : undefined);
  }

  const client = await pool.connect();
  const lost = Promise.withResolvers<never>();
  let discard = false;
  function onError(error: unknown) {
    discard = true;
    lost.reject(error instanceof Error ? error : new Error("Database connection lost"));
  }
  client.on("error", onError);
  try {
    return await Promise.race([lost.promise, (async () => {
      await client.query(readOnlySnapshot ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
      for (const timeout of timeouts) await client.query(timeout);
      const result = await work(drizzle({ client, schema }));
      await client.query("COMMIT");
      return result;
    })()]);
  } catch (error) {
    if (!discard) {
      try {
        await Promise.race([lost.promise, client.query("ROLLBACK")]);
      } catch {
        discard = true;
      }
    }
    throw error;
  } finally {
    client.release(discard);
    client.removeListener("error", onError);
  }
}
