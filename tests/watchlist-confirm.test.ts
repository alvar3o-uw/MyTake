import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { saveEntryFieldAction, setShowStatusAction, updateEntryAction } from "../app/actions/entries";
import { entries, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: owner } }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const owner = randomUUID();

beforeAll(async () => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected catalogue lookup"); }));
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values({ id: owner, name: "Owner", email: "owner@example.test" });
});
beforeEach(async () => { await db.delete(entries); });
afterAll(async () => {
  vi.unstubAllGlobals();
  await pg.close();
});

async function entry(mediaType: "movie" | "tv", rating: number | null, take: string | null) {
  const [row] = await db.insert(entries).values({
    userId: owner, mediaType, tmdbId: 101, status: "watching", rating, take,
    progressRevision: 2, headerRevision: 3,
  }).returning();
  return row;
}

async function stored(id: string) {
  const [row] = await db.select().from(entries).where(eq(entries.id, id));
  return row;
}

function move(row: typeof entries.$inferSelect, progressRevision?: number, headerRevision?: number) {
  if (row.mediaType === "tv") return setShowStatusAction(row.id, "watchlist", progressRevision, headerRevision);
  const form = new FormData();
  form.set("id", row.id);
  form.set("status", "watchlist");
  if (progressRevision !== undefined) form.set("progressRevision", String(progressRevision));
  if (headerRevision !== undefined) form.set("headerRevision", String(headerRevision));
  return updateEntryAction(form);
}

const emptyCounts = { tickCount: 0, episodeRatingCount: 0, seasonRatingCount: 0 };

for (const mediaType of ["movie", "tv"] as const) {
  test.each([
    { rating: 80, take: "Saved take", clears: { clearsRating: true, clearsTake: true } },
    { rating: 0, take: null, clears: { clearsRating: true } },
    { rating: null, take: "Saved take", clears: { clearsTake: true } },
  ])(`${mediaType} requires confirmation for rating $rating and take $take before clearing them`, async ({ rating, take, clears }) => {
    const row = await entry(mediaType, rating, take);
    const ask = { ok: false, error: "confirm-needed", ...emptyCounts, ...clears, progressRevision: 2, headerRevision: 3 };
    expect(await move(row)).toEqual(ask);
    expect(await stored(row.id)).toEqual(row);
    expect(await move(row, 2)).toEqual(ask);
    expect(await move(row, undefined, 3)).toEqual(ask);
    expect(await move(row, 2, 3)).toMatchObject({
      ok: true, entry: { status: "watchlist", rating: null, take: null, progressRevision: 2, headerRevision: 4 },
    });
    expect(await stored(row.id)).toMatchObject({ status: "watchlist", rating: null, take: null });
  });

  test(`${mediaType} with nothing to lose moves without confirmation`, async () => {
    const row = await entry(mediaType, null, null);
    expect(await move(row)).toMatchObject({ ok: true, entry: { status: "watchlist", progressRevision: 2, headerRevision: 3 } });
  });

  test.each([
    { field: "rating" as const, value: "7.5", rating: 75, take: "Saved take" },
    { field: "take" as const, value: "New take", rating: 80, take: "New take" },
  ])(`${mediaType} re-asks after a concurrent $field edit with unchanged progress`, async ({ field, value, rating, take }) => {
    const row = await entry(mediaType, 80, "Saved take");
    const ask = { ok: false, error: "confirm-needed", ...emptyCounts, clearsRating: true, clearsTake: true,
      progressRevision: 2, headerRevision: 3 };
    expect(await move(row)).toEqual(ask);
    expect(await saveEntryFieldAction(row.id, field, value)).toMatchObject({
      ok: true, entry: { rating, take, progressRevision: 2, headerRevision: 4 },
    });
    expect(await move(row, 2, 3)).toEqual({ ...ask, headerRevision: 4 });
    expect(await stored(row.id)).toMatchObject({ status: "watching", rating, take });
    expect(await move(row, 2, 4)).toMatchObject({ ok: true, entry: { status: "watchlist", rating: null, take: null } });
  });
}
