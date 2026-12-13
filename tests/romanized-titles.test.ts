import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { PgliteSession } from "drizzle-orm/pglite";
import { expect, test, vi } from "vitest";
import { checkTitle } from "../lib/tmdb";
import { requestTmdb } from "../lib/tmdb/request";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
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
    const config = { migrationsFolder: "drizzle" };
    const migrations = readMigrationFiles(config);
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(pg, dialect, undefined);
    await dialect.migrate(migrations.slice(0, 6), session, config);

    const day = 86_400_000;
    const now = Date.now();
    const recent = new Date(now - 3 * day);
    const nearExpiry = new Date(now - 145 * day);
    await pg.query(`
      INSERT INTO titles (media_type, tmdb_id, state, medium, checked_at, name, sort_name, is_romaji, refreshed_at)
      VALUES ('tv', 1, 'ok', 'TV', $1, 'Iroha', 'iroha', true, $1),
             ('tv', 2, 'ok', 'TV', $1, 'Other show', 'other show', false, $1),
             ('tv', 3, 'gone', NULL, $1, NULL, NULL, NULL, NULL),
             ('tv', 4, 'ok', 'TV', $2, 'Haiku', 'haiku', true, $2)
    `, [recent.toISOString(), nearExpiry.toISOString()]);
    const read = async () => (await pg.query<{ refreshed_at: Date | null }>("SELECT * FROM titles ORDER BY tmdb_id")).rows;
    const before = await read();

    await dialect.migrate(migrations.slice(6, 7), session, config);

    const after = await read();
    expect(after).toEqual([
      { ...before[0], refreshed_at: expect.any(Date) },
      before[1],
      before[2],
      { ...before[3], refreshed_at: expect.any(Date) },
    ]);
    for (const row of [after[0], after[3]]) {
      const refreshed = row.refreshed_at!.getTime();
      expect(refreshed).toBeLessThan(now - 30 * day);
      expect(refreshed).toBeGreaterThan(now - 150 * day);
    }
  } finally {
    await pg.close();
  }
});
