import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle, PgliteSession } from "drizzle-orm/pglite";
import { expect, test, vi } from "vitest";
import { titles } from "../lib/db/schema";
import { checkTitle } from "../lib/tmdb";
import { requestTmdb } from "../lib/tmdb/request";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));
vi.mock("../lib/tmdb/request", { spy: true });

test.each([
  ["an English original without an en-US translation", "en", "Some English Show", undefined, "Some English Show", false],
  ["an English original with an en-US translation", "en", "Some English Show", "Localized Show", "Localized Show", false],
  ["a Japanese original without an en-US translation", "ja", "いろは", undefined, "Iroha", true],
] as const)("chooses the display name for %s", async (_label, language, original, translation, name, isRomaji) => {
  vi.mocked(requestTmdb).mockResolvedValueOnce({
    id: 1,
    name: original,
    original_name: original,
    original_language: language,
    genres: [],
    origin_country: [language === "en" ? "US" : "JP"],
    translations: { translations: translation === undefined ? [] : [
      { iso_639_1: "en", iso_3166_1: "US", data: { name: translation } },
    ] },
    alternative_titles: { results: [{ type: "Romaji", title: language === "en" ? "Samu Ingurisshu Sho" : "Iroha" }] },
  });

  await expect(checkTitle("tv", 1)).resolves.toMatchObject({ name, isRomaji });
});

test("the migration makes ok romaji copies due while keeping them readable", async () => {
  const pg = new PGlite();
  try {
    const db = drizzle(pg);
    const config = { migrationsFolder: "drizzle" };
    const migrations = readMigrationFiles(config);
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(pg, dialect, undefined);
    await dialect.migrate(migrations.slice(0, 6), session, config);

    const day = 86_400_000;
    const now = Date.now();
    const recent = new Date(now - 3 * day);
    const nearExpiry = new Date(now - 145 * day);
    const copy = { mediaType: "tv", state: "ok", medium: "TV", checkedAt: recent } as const;
    await db.insert(titles).values([
      { ...copy, tmdbId: 1, name: "Iroha", sortName: "iroha", isRomaji: true, refreshedAt: recent },
      { ...copy, tmdbId: 2, name: "Other show", sortName: "other show", isRomaji: false, refreshedAt: recent },
      { mediaType: "tv", tmdbId: 3, state: "gone", checkedAt: recent },
      { ...copy, tmdbId: 4, name: "Haiku", sortName: "haiku", isRomaji: true, refreshedAt: nearExpiry, checkedAt: nearExpiry },
    ]);
    const before = await db.select().from(titles).orderBy(titles.tmdbId);

    await dialect.migrate(migrations.slice(6, 7), session, config);

    const after = await db.select().from(titles).orderBy(titles.tmdbId);
    expect(after).toEqual([
      { ...before[0], refreshedAt: expect.any(Date) },
      before[1],
      before[2],
      { ...before[3], refreshedAt: expect.any(Date) },
    ]);
    for (const row of [after[0], after[3]]) {
      const refreshed = row.refreshedAt!.getTime();
      expect(refreshed).toBeLessThan(now - 30 * day);
      expect(refreshed).toBeGreaterThan(now - 150 * day);
    }
  } finally {
    await pg.close();
  }
});
