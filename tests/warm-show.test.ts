// The early load behind "Open Show" (GET /api/shows/<id>/warm): the owner's show only, and nothing in the answer.
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET } from "../app/api/shows/[id]/warm/route";
import { entries, user } from "../lib/db/schema";
import { getShowCatalog, TmdbError } from "../lib/tmdb";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => viewer ? { user: { id: viewer } } : null }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/tmdb", async (load) => ({ ...await load<typeof import("../lib/tmdb")>(), getShowCatalog: vi.fn() }));

const pg = new PGlite();
const db = drizzle(pg);
const catalog = vi.mocked(getShowCatalog);
const owner = randomUUID();
const other = randomUUID();
let viewer: string | null;
const own = randomUUID();
const foreign = randomUUID();
const film = randomUUID();

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([
    { id: owner, name: "Owner", email: "owner@example.test" },
    { id: other, name: "Other", email: "other@example.test" },
  ]);
  await db.insert(entries).values([
    { id: own, userId: owner, mediaType: "tv", tmdbId: 1, status: "watching" },
    { id: foreign, userId: other, mediaType: "tv", tmdbId: 2, status: "watching" },
    { id: film, userId: owner, mediaType: "movie", tmdbId: 3, status: "watched" },
  ]);
});
afterAll(() => pg.close());
beforeEach(() => {
  viewer = owner;
  catalog.mockReset().mockResolvedValue({ seasons: [], lists: [], fetchedAt: new Date() });
});

const warm = (id: string) => GET(new Request("http://localhost/"), { params: Promise.resolve({ id }) });

test("the owner's show loads its episode lists and answers with nothing", async () => {
  const response = await warm(own);
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(catalog.mock.calls).toEqual([[1]]);
});

test("another user's show, a film, an unknown id and a bad id all answer 404 and load nothing", async () => {
  for (const id of [foreign, film, randomUUID(), "nope"]) expect((await warm(id)).status).toBe(404);
  expect(catalog).not.toHaveBeenCalled();
});

test("signed out: 401 and nothing loads", async () => {
  viewer = null;
  expect((await warm(own)).status).toBe(401);
  expect(catalog).not.toHaveBeenCalled();
});

test("TMDB down isn't an error: the page will say so itself", async () => {
  catalog.mockRejectedValue(new TmdbError("unavailable"));
  expect((await warm(own)).status).toBe(204);
});
