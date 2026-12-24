import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";

const { user } = createRequire(import.meta.url)("../lib/db/schema.ts");

export async function deleteAccount(db, email) {
  await db.delete(user).where(eq(user.email, email));
}

export async function clearLeftovers(db) {
  const deleted = await db.delete(user)
    .where(sql`${user.email} ~ ${"^ui-[0-9a-f]{24}@example\\.test$"}`)
    .returning({ id: user.id });
  return deleted.length;
}
