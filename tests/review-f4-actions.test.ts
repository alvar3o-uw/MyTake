import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { DrizzleQueryError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { addEntryAction } from "../app/actions/entries";
import { entries, user } from "../lib/db/schema";

const { auth, getDb, revalidatePath } = vi.hoisted(() => ({
  auth: { userId: "" }, getDb: vi.fn(), revalidatePath: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/auth", () => ({ getAuth: () => ({ api: {
  getSession: async () => ({ user: { id: auth.userId } }),
} }) }));
vi.mock("../lib/db", () => ({ getDb }));

const pg = new PGlite();
const db = drizzle(pg);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  auth.userId = randomUUID();
  await db.insert(user).values({ id: auth.userId, email: "fixture@example.test", name: "Fixture" });
});
afterAll(() => pg.close());

test("an add whose placement lookup fails still reports success and revalidates the library", async () => {
  const bind = "Private placement bind";
  const placementRead = vi.fn(() => {
    expect.soft(revalidatePath).toHaveBeenCalledExactlyOnceWith("/library");
    throw new DrizzleQueryError("Fixture rank query", [bind], Object.assign(new Error(bind), { code: "57014" }));
  });
  getDb.mockReturnValueOnce(db).mockImplementationOnce(placementRead);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", async () => Response.json({
    id: 1, original_title: "Fixture title", release_date: "2026-01-01", original_language: "en",
    genres: [], origin_country: ["US"], translations: { translations: [] }, alternative_titles: { titles: [] },
  }));
  const form = new FormData();
  form.set("mediaType", "movie");
  form.set("tmdbId", "1");
  form.set("status", "watched");
  try {
    const result = await addEntryAction(form).catch((error: unknown) => error);
    expect.soft(result).toMatchObject({ ok: true, entry: { tmdbId: 1 }, placement: null });
    expect.soft(placementRead).toHaveBeenCalledOnce();
    expect.soft(await db.select().from(entries)).toMatchObject([{ tmdbId: 1, userId: auth.userId }]);
    expect.soft(log.mock.calls).toEqual([["Could not place saved entry in library", "57014"]]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(bind);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
