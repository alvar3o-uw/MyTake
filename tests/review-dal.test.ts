import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { getAuth } from "../lib/auth";
import { addEntry, listEntries, listSampleEntries, verifySession } from "../lib/dal";
import { entries } from "../lib/db/schema";
import { checkTitle, getTitleDetails, type CatalogTitle } from "../lib/tmdb";

const { headers } = vi.hoisted(() => ({ headers: vi.fn<() => Promise<Headers>>() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/tmdb", { spy: true });
vi.mock("../fixtures/sample-library.json", () => ({
  default: {
    entries: [99173001, 99173002, 99173003].map((tmdbId) => ({
      mediaType: "movie", tmdbId, status: "watchlist", rating: null, take: null,
    })),
  },
}));

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
const slowId = 99173001;
const catalog = [
  { id: slowId, name: "Auburn Observatory" },
  { id: 99173002, name: "Velvet Causeway" },
  { id: 99173003, name: "Brass Trestle" },
].map((title): CatalogTitle => ({
  ...title, mediaType: "movie", medium: "Film", isRomaji: false,
  year: null, posterUrl: null, stillUrl: null,
}));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  headers.mockReset();
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await pg.close();
});

async function signUp() {
  const response = await getAuth().handler(new Request(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({
      email: `${randomUUID()}@example.test`, password: "sample8!", name: "Fixture User",
    }),
  }));
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("better-auth.session_token="));
  if (!cookie) throw new Error("Fixture sign-up did not set a session cookie");
  headers.mockResolvedValue(new Headers({ cookie: cookie.split(";", 1)[0] }));
  const { user } = await response.json();
  return user.id as string;
}

test("prerender waits for request headers before initializing auth without env", async () => {
  vi.stubEnv("BETTER_AUTH_URL", undefined);
  vi.stubEnv("BETTER_AUTH_SECRET", undefined);
  const pendingHeaders = Promise.withResolvers<Headers>();
  headers.mockReturnValue(pendingHeaders.promise);

  const session = verifySession();
  const observed = session.catch((error: unknown) => error);
  // Reject only if the prerender actually reaches headers(), leaving that await pending first.
  if (headers.mock.calls.length) {
    pendingHeaders.reject(new Error("Prerender stopped at headers"));
  }
  expect(await observed).toEqual(new Error("Prerender stopped at headers"));
  expect(headers).toHaveBeenCalledOnce();
});

test("listEntries returns the two ready titles by 2500 ms and lets the late lookup finish", async () => {
  const userId = await signUp();
  await db.insert(entries).values(catalog.map(({ id, mediaType }): typeof entries.$inferInsert => ({
    userId, tmdbId: id, mediaType, status: "watchlist",
  })));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const started = Promise.withResolvers<void>();
  const delayed = vi.fn(() => catalog[0]);
  vi.mocked(getTitleDetails).mockImplementation(async (_mediaType, id) => {
    started.resolve();
    if (id === slowId) return new Promise((resolve) => setTimeout(() => resolve(delayed()), 3500));
    return catalog.find((title) => title.id === id)!;
  });

  const result = vi.fn();
  const listing = listEntries().then(result);
  await started.promise;
  await vi.advanceTimersByTimeAsync(2500);
  try {
    expect(result).toHaveBeenCalledWith([
      expect.objectContaining({ tmdbId: catalog[2].id, title: catalog[2] }),
      expect.objectContaining({ tmdbId: catalog[1].id, title: catalog[1] }),
      expect.objectContaining({ tmdbId: slowId, title: null }),
    ]);
    expect(delayed).not.toHaveBeenCalled();
  } finally {
    await vi.advanceTimersByTimeAsync(1000);
    await listing;
  }
  expect(delayed).toHaveBeenCalledOnce();
  expect(result.mock.calls[0][0][2].title).toBeNull();
});

test("listSampleEntries returns immediately when every title is ready", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(getTitleDetails).mockImplementation(async (_mediaType, id) => catalog.find((title) => title.id === id)!);

  const result = vi.fn();
  const listing = listSampleEntries().then(result);
  await vi.advanceTimersByTimeAsync(0);
  try {
    expect(result).toHaveBeenCalledWith([
      expect.objectContaining({ title: catalog[0] }),
      expect.objectContaining({ title: catalog[2] }),
      expect.objectContaining({ title: catalog[1] }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await vi.advanceTimersByTimeAsync(2500);
    await listing;
  }
});

test("listSampleEntries handles a lookup rejecting after the display budget", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const failure = vi.fn(() => new Error("Fixture lookup failed late"));
  vi.mocked(getTitleDetails).mockImplementation(async (_mediaType, id) => {
    if (id === slowId) return new Promise((_, reject) => setTimeout(() => reject(failure()), 3500));
    return catalog.find((title) => title.id === id)!;
  });

  const result = vi.fn();
  const rejected = vi.fn();
  const listing = listSampleEntries().then(result, rejected);
  await vi.advanceTimersByTimeAsync(2500);
  try {
    expect(result).toHaveBeenCalledWith([
      expect.objectContaining({ title: catalog[2] }),
      expect.objectContaining({ title: catalog[1] }),
      expect.objectContaining({ tmdbId: slowId, title: null }),
    ]);
  } finally {
    await vi.advanceTimersByTimeAsync(1000);
    await listing;
  }
  expect(failure).toHaveBeenCalledOnce();
  expect(rejected).not.toHaveBeenCalled();
});

test("addEntry stops at three insert attempts if none yields a row or winner", async () => {
  await signUp();
  vi.mocked(checkTitle).mockResolvedValue(catalog[0]);
  await pg.exec(`
    CREATE SEQUENCE fixture_insert_attempts;
    CREATE FUNCTION suppress_fixture_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('fixture_insert_attempts') > 3 THEN
        RAISE EXCEPTION 'Fixture stopped an unexpected fourth insert';
      END IF;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER suppress_fixture_insert BEFORE INSERT ON entries
    FOR EACH ROW WHEN (NEW.tmdb_id = 99173001) EXECUTE FUNCTION suppress_fixture_insert();
  `);

  const result = await addEntry({ tmdbId: slowId, mediaType: "movie", status: "watchlist" })
    .catch((error: unknown) => error);
  const { rows } = await pg.query("SELECT last_value::integer AS attempts FROM fixture_insert_attempts");
  expect(rows).toEqual([{ attempts: 3 }]);
  expect(result).toBeInstanceOf(Error);
  expect((result as Error).constructor).toBe(Error);
}, 5000);

test.each(["/list-sessions", "/delete-user/callback"])("the HTTP handler turns off %s", async (path) => {
  await signUp();
  const response = await getAuth().handler(new Request(`${origin}/api/auth${path}`, {
    headers: await headers(),
  }));
  expect(response.status).toBe(404);
});

test.each(["/callback/fixture-provider", "/reset-password/fixture-token"])(
  "the HTTP handler turns off the parameterized route %s",
  async (path) => {
    const response = await getAuth().handler(new Request(`${origin}/api/auth${path}`));
    expect(response.status).toBe(404);
  },
);

test.each(["/change-password", "/change-email", "/update-user"])(
  "the HTTP handler leaves POST %s disabled for signed-in users",
  async (path) => {
    await signUp();
    const requestHeaders = await headers();
    requestHeaders.set("origin", origin);
    requestHeaders.set("content-type", "application/json");
    const response = await getAuth().handler(new Request(`${origin}/api/auth${path}`, {
      method: "POST", headers: requestHeaders, body: "{}",
    }));
    expect(response.status).toBe(404);
  },
);
