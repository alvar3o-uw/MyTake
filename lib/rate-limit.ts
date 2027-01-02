import "server-only";

import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { searchRateLimit } from "./db/schema";

export async function countAccountOperation(userId: string, operation: string, windowMs: number, db = getDb()) {
  const now = Date.now();
  const expired = sql`${searchRateLimit.windowStart} <= ${now - windowMs}`;
  const [bucket] = await db.insert(searchRateLimit)
    .values({ userId, operation, windowStart: now, count: 1 })
    .onConflictDoUpdate({
      target: [searchRateLimit.userId, searchRateLimit.operation],
      set: {
        windowStart: sql`case when ${expired} then excluded.window_start else ${searchRateLimit.windowStart} end`,
        count: sql`case when ${expired} then 1 else ${searchRateLimit.count} + 1 end`,
      },
    })
    .returning({ count: searchRateLimit.count, windowStart: searchRateLimit.windowStart });
  if (!bucket) throw new Error("Rate limit returned no bucket");
  return bucket;
}
