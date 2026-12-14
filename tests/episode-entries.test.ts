import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle, PgliteSession } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test } from "vitest";

const pg = new PGlite();
const config = { migrationsFolder: "drizzle" };
const verified = "2026-12-11T00:00:00Z";

beforeAll(async () => migrate(drizzle(pg), config));
afterAll(async () => pg.close());

async function seedEntry(client = pg) {
  const owner = randomUUID();
  const entry = randomUUID();
  await client.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    owner, "Fixture", `${owner}@example.test`,
  ]);
  await client.query(`
    INSERT INTO entries (id, user_id, media_type, tmdb_id, status)
    VALUES ($1, $2, 'tv', 101, 'watching')
  `, [entry, owner]);
  return { entry, owner };
}

type Fixture = Awaited<ReturnType<typeof seedEntry>>;

function tick({ entry, owner }: Fixture, { tmdbId = 201, season = 2, episode = 5, checked = verified }: {
  tmdbId?: number; season?: number | null; episode?: number | null; checked?: string | null;
} = {}) {
  return pg.query(`
    INSERT INTO episode_ticks (id, entry_id, user_id, tmdb_episode_id, season_number, episode_number, verified_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [randomUUID(), entry, owner, tmdbId, season, episode, checked]);
}

function rateSeason({ entry, owner }: Fixture, { tmdbId = 301, season = 2, rating = 75, checked = verified }: {
  tmdbId?: number; season?: number | null; rating?: number; checked?: string | null;
} = {}) {
  return pg.query(`
    INSERT INTO season_ratings (id, entry_id, user_id, tmdb_season_id, season_number, rating, verified_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [randomUUID(), entry, owner, tmdbId, season, rating, checked]);
}

test("0007 upgrades PGlite, defaults existing entry revisions to zero and makes existing TV copies due", async () => {
  const old = new PGlite();
  try {
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(old, dialect, undefined);
    await dialect.migrate(readMigrationFiles(config).slice(0, 7), session, config);
    const { entry } = await seedEntry(old);
    await old.exec(`
      INSERT INTO titles (media_type, tmdb_id, state, medium, name, sort_name, is_romaji, refreshed_at, checked_at)
      VALUES ('tv', 101, 'ok', 'TV', 'Show', 'show', false, timezone('UTC', now()), timezone('UTC', now())),
             ('movie', 101, 'ok', 'Film', 'Film', 'film', false, timezone('UTC', now()), timezone('UTC', now()))
    `);

    await migrate(drizzle(old), config);

    expect((await old.query("SELECT progress_revision FROM entries WHERE id = $1", [entry])).rows)
      .toEqual([{ progress_revision: 0 }]);
    expect((await old.query(`
      SELECT media_type, last_aired_season, season_count, refreshed_at = checked_at AS same_stamp,
        refreshed_at < timezone('UTC', now()) - interval '7 days' AS due,
        refreshed_at < timezone('UTC', now()) - interval '150 days' AS expired
      FROM titles ORDER BY media_type
    `)).rows).toEqual([
      { media_type: "movie", last_aired_season: null, season_count: null, same_stamp: true, due: false, expired: false },
      { media_type: "tv", last_aired_season: null, season_count: null, same_stamp: false, due: true, expired: false },
    ]);
  } finally {
    await old.close();
  }
});

test("L1 migration 0009 preserves existing title rows with nullable airing columns", async () => {
  const old = new PGlite();
  try {
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(old, dialect, undefined);
    await dialect.migrate(readMigrationFiles(config).slice(0, 9), session, config);
    await old.exec(`
      INSERT INTO titles (media_type, tmdb_id, state, medium, name, sort_name, is_romaji, refreshed_at, checked_at)
      VALUES ('tv', 101, 'ok', 'TV', 'Existing show', 'existing show', false, now(), now()),
             ('movie', 101, 'ok', 'Film', 'Existing film', 'existing film', false, now(), now())
    `);

    await migrate(drizzle(old), config);

    const empty = {
      last_aired_episode_season: null, last_aired_episode_number: null, last_aired_episode_air_date: null,
      next_episode_season: null, next_episode_number: null, next_episode_air_date: null,
      airing_status: null, in_production: null,
    };
    const result = await old.query(`
      SELECT name, last_aired_episode_season, last_aired_episode_number, last_aired_episode_air_date,
        next_episode_season, next_episode_number, next_episode_air_date, airing_status, in_production
      FROM titles ORDER BY media_type
    `);
    expect(result.rows).toEqual([{ name: "Existing film", ...empty }, { name: "Existing show", ...empty }]);
    await expect(old.exec("UPDATE titles SET in_production = true WHERE media_type = 'movie'"))
      .rejects.toMatchObject({ code: "23514" });
  } finally {
    await old.close();
  }
});

test("L3 AC9 migration 0010 rejects a take on an existing Watchlist row", async () => {
  const old = new PGlite();
  try {
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(old, dialect, undefined);
    await dialect.migrate(readMigrationFiles(config).slice(0, 10), session, config);
    const { entry } = await seedEntry(old);
    await old.query("UPDATE entries SET status = 'watchlist' WHERE id = $1", [entry]);

    await migrate(drizzle(old), config);

    await expect(old.query("UPDATE entries SET take = 'Direct write' WHERE id = $1", [entry]))
      .rejects.toMatchObject({ code: "23514", constraint: "entries_watchlist_take_check" });
    expect((await old.query("SELECT status, take FROM entries WHERE id = $1", [entry])).rows)
      .toEqual([{ status: "watchlist", take: null }]);
  } finally {
    await old.close();
  }
});

test("episode tick constraints reject invalid IDs, copies and duplicates", async () => {
  const fixture = await seedEntry();
  for (const invalid of [
    { tmdbId: 0 }, { season: 0 }, { episode: 0 }, { season: null }, { episode: null },
    { season: null, episode: null }, { checked: null },
  ]) {
    await expect(tick(fixture, invalid), JSON.stringify(invalid)).rejects.toMatchObject({ code: "23514" });
  }
  await tick(fixture);
  await expect(tick(fixture)).rejects.toMatchObject({ code: "23505" });
});

test("season rating constraints reject out-of-range ratings, invalid IDs, copies and duplicates", async () => {
  const fixture = await seedEntry();
  for (const invalid of [{ rating: 101 }, { rating: -1 }, { tmdbId: 0 }, { season: 0 }, { season: null }, { checked: null }]) {
    await expect(rateSeason(fixture, invalid), JSON.stringify(invalid)).rejects.toMatchObject({ code: "23514" });
  }
  await rateSeason(fixture);
  await expect(rateSeason(fixture)).rejects.toMatchObject({ code: "23505" });
});

test.each(["entry", "account"] as const)("AC14 deleting the %s cascades to its episode ticks and season ratings", async (parent) => {
  const fixture = await seedEntry();
  await tick(fixture);
  await rateSeason(fixture);

  if (parent === "entry") await pg.query("DELETE FROM entries WHERE id = $1", [fixture.entry]);
  else await pg.query('DELETE FROM "user" WHERE id = $1', [fixture.owner]);

  expect((await pg.query("SELECT id FROM episode_ticks WHERE entry_id = $1", [fixture.entry])).rows).toEqual([]);
  expect((await pg.query("SELECT id FROM season_ratings WHERE entry_id = $1", [fixture.entry])).rows).toEqual([]);
});

test("AC15 the TMDB purge removes copies and preserves user records and their IDs", async () => {
  const purge = await readFile("scripts/purge-tmdb.sql", "utf8");
  const fixture = await seedEntry();
  await tick(fixture);
  await rateSeason(fixture);
  await pg.exec(`
    INSERT INTO titles (media_type, tmdb_id, state, medium, name, sort_name, is_romaji, refreshed_at, checked_at,
      last_aired_season, season_count)
    VALUES ('tv', 101, 'ok', 'TV', 'Show', 'show', false, timezone('UTC', now()), timezone('UTC', now()), 2, 3)
  `);
  const read = async () => ({
    entries: (await pg.query("SELECT * FROM entries WHERE id = $1", [fixture.entry])).rows,
    ticks: (await pg.query("SELECT * FROM episode_ticks WHERE entry_id = $1", [fixture.entry])).rows,
    ratings: (await pg.query("SELECT * FROM season_ratings WHERE entry_id = $1", [fixture.entry])).rows,
  });
  const before = await read();

  await pg.exec(purge);

  expect((await pg.query("SELECT * FROM titles")).rows).toEqual([]);
  expect(await read()).toEqual({
    entries: before.entries,
    ticks: [{ ...before.ticks[0] as object, season_number: null, episode_number: null, verified_at: null }],
    ratings: [{ ...before.ratings[0] as object, season_number: null, verified_at: null }],
  });
});

test("S1 migration 0010 rejects a legacy Watchlist take with 23514 and preserves the take", async () => {
  const old = new PGlite();
  try {
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(old, dialect, undefined);
    await dialect.migrate(readMigrationFiles(config).slice(0, 10), session, config);
    const { entry } = await seedEntry(old);
    await old.query("UPDATE entries SET status = 'watchlist', take = 'Legacy take' WHERE id = $1", [entry]);

    await expect(migrate(drizzle(old), config)).rejects.toMatchObject({
      cause: { code: "23514", constraint: "entries_watchlist_take_check" },
    });
    expect((await old.query("SELECT status, take FROM entries WHERE id = $1", [entry])).rows)
      .toEqual([{ status: "watchlist", take: "Legacy take" }]);
  } finally {
    await old.close();
  }
});
