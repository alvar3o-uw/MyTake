import { createSignedInAccount } from "./helpers/session";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST as auth } from "../app/api/auth/[...all]/route";
import { GET as progress } from "../app/api/cron/progress/route";
import { GET as titles } from "../app/api/cron/titles/route";
import { entries, session, titles as catalog } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({
  sendMail: async () => ({ accepted: [mailbox], rejected: [], response: "250 OK" }),
}) } }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "https://mytake.example.test";
const mailbox = "mailer@example.test";
const secret = randomUUID();
const key = randomUUID();
const reports: string[] = [];
const posts: string[] = [];
let requestHeaders = new Headers();
let owner: string;
let invalidateSession = false;
let selfTest: typeof import("../app/api/cron/self-test/route");

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomUUID(), BETTER_AUTH_TELEMETRY: "false",
    GMAIL_USER: mailbox, GMAIL_APP_PASSWORD: randomUUID(), CRON_SECRET: secret,
    HEALTHCHECKS_PING_KEY: key, TMDB_READ_ACCESS_TOKEN: randomUUID(),
  })) vi.stubEnv(name, value);
  await migrate(db, { migrationsFolder: "drizzle" });
  const account = await createSignedInAccount(auth, origin, db, { password: randomUUID() });
  owner = account.id;
  vi.stubEnv("SELF_TEST_EMAIL", account.email);
  vi.stubEnv("SELF_TEST_PASSWORD", account.password);
  selfTest = await import("../app/api/cron/self-test/route");
});

beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  await db.delete(session);
  reports.length = posts.length = 0;
  invalidateSession = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { origin: host, pathname } = new URL(req.url);
    if (host === "https://hc-ping.com") {
      reports.push(pathname.replace("/" + key + "/mytake-", "") + " " + await req.text());
      return new Response("OK");
    }
    if (host === "https://api.themoviedb.org") {
      const id = Number(pathname.split("/").at(-1));
      if (id === 1) return new Response(null, { status: 503 });
      return Response.json({
        id, original_name: "Fixture", original_language: "en", genres: [], origin_country: [],
        seasons: [], translations: { translations: [] }, alternative_titles: { results: [] },
      });
    }
    if (host !== origin) throw new Error("Unexpected host");
    requestHeaders = req.headers;
    posts.push(pathname);
    if (pathname === "/api/cron/self-test") return selfTest.POST(req);
    const response = await auth(req);
    if (invalidateSession && pathname === "/api/auth/sign-in/email") await db.delete(session);
    return response;
  });
});

afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function request(job: string) {
  return new Request(origin + "/api/cron/" + job, { headers: { authorization: "Bearer " + secret } });
}

async function seedShows(ids: number[]) {
  await db.insert(catalog).values(ids.map(tmdbId => ({
    mediaType: "tv" as const, tmdbId, state: "pending" as const,
  })));
  await db.insert(entries).values(ids.map(tmdbId => ({
    userId: owner, mediaType: "tv" as const, tmdbId, status: "watched" as const,
  })));
}

test("an expired session fails sign-in, skips save and still attempts sign-out", async () => {
  invalidateSession = true;
  const response = await selfTest.GET(request("self-test"));
  expect(await response.json()).toEqual({ signIn: false, save: false, email: true });
  expect(reports.sort()).toEqual([
    "email success", "save/fail not tested: sign-in failed", "sign-in/fail sign-in failed",
  ]);
  expect(posts).toEqual(["/api/auth/sign-in/email", "/api/auth/sign-out"]);
});

test("a failed show-copy query counts the due title only as failed", async () => {
  await seedShows([3]);
  await pg.exec("ALTER TABLE entries RENAME COLUMN favourite_episode_observed_at TO unavailable");
  try {
    const response = await titles(request("titles"));
    expect(await response.json()).toEqual({ refreshed: 0, gone: 0, failed: 1, deleted: 0 });
    expect(reports).toEqual(["titles/fail all titles failed"]);
  } finally {
    await pg.exec("ALTER TABLE entries RENAME COLUMN unavailable TO favourite_episode_observed_at");
  }
});

test("each nightly save changes the stored rating", async () => {
  await db.insert(entries).values({
    userId: owner, mediaType: "movie", tmdbId: 10, status: "watched", rating: 80,
  });
  let previous: number | null = 80;
  for (let night = 0; night < 2; night++) {
    const response = await selfTest.GET(request("self-test"));
    expect(await response.json()).toMatchObject({ signIn: true, save: true });
    const [stored] = await db.select({ rating: entries.rating }).from(entries);
    expect(stored.rating).toEqual(expect.any(Number));
    expect(stored.rating).not.toBe(previous);
    previous = stored.rating;
  }
});

test("one checked show and one failure send exactly one progress success", async () => {
  await seedShows([1, 4]);
  const response = await progress(request("progress"));
  expect(await response.json()).toEqual({ checked: 1, moved: 0, failed: 1, deadlineReached: false });
  expect(reports).toEqual(["progress success"]);
});
