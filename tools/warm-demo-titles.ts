import { warmDemoTitles } from "../lib/catalogue-maintenance.ts";
import { openDb } from "../lib/db/index.ts";

if (import.meta.main) {
  const { DATABASE_URL, TMDB_READ_ACCESS_TOKEN } = process.env;
  if (!DATABASE_URL || !TMDB_READ_ACCESS_TOKEN) {
    console.error("DATABASE_URL and TMDB_READ_ACCESS_TOKEN are required.");
    process.exitCode = 1;
  } else {
    const db = openDb(DATABASE_URL, () => console.error("Database connection lost."));
    try {
      const count = await warmDemoTitles(db);
      console.log(`Warmed ${count} demo titles.`);
    } catch {
      console.error("Could not warm all demo titles. Check the database and TMDB, then rerun.");
      process.exitCode = 1;
    } finally {
      await db.$client.end();
    }
  }
}
