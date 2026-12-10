import "server-only";

import { Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

let db: (NeonDatabase<typeof schema> & { $client: Pool }) | undefined;

export function getDb() {
  if (!db) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is required");

    const pool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 5000, connectionTimeoutMillis: 5000 });
    pool.on("error", (error: Error) => console.error("Neon connection pool error", error));
    db = drizzle({ client: pool, schema });
  }
  return db;
}
