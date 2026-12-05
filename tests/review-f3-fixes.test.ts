import { randomBytes, randomUUID } from "node:crypto";
import { format } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";
import { entries, searchRateLimit, verification } from "../lib/db/schema";

const { after } = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TEST", "false");
  return { after: vi.fn<(task: () => Promise<void>) => void>() };
});
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/mail", () => ({ isMailConfigured: () => true, sendPasswordResetEmail: vi.fn() }));

const origin = "http://127.0.0.1:3000";
const password = "fixture current password";
const pg = new PGlite();
const db = drizzle(pg);
let address = 0;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  await migrate(db, { migrationsFolder: "drizzle" });
});

afterEach(() => {
  after.mockClear();
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function send(path: string, body?: object, cookie?: string) {
  const headers = new Headers({ origin, "x-forwarded-for": `192.0.2.${++address}` });
  if (cookie) headers.set("cookie", cookie);
  if (body) headers.set("content-type", "application/json");
  const request = new Request(`${origin}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers,
    body: body && JSON.stringify(body),
  });
  return body ? POST(request) : GET(request);
}

async function signUp() {
  const email = `${randomUUID()}@example.test`;
  const response = await send("/sign-up/email", { email, password, name: "Fixture User" });
  expect(response.status).toBe(200);
  const { user, token } = await response.json() as { user: { id: string }; token: string };
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("better-auth.session_token="));
  if (!cookie) throw new Error("Fixture did not get a session cookie");
  return { email, id: user.id, token, cookie: cookie.split(";", 1)[0] };
}

function captureConsole() {
  const logs = (["error", "warn", "info", "debug", "log"] as const)
    .map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  return () => logs.flatMap((log) => log.mock.calls.map((args) => format(...args))).join("\n");
}

function expectRedacted(output: string, details: Record<string, string>) {
  const exposed = Object.entries(details).filter(([, value]) => output.includes(value));
  expect(exposed.map(([label]) => label)).toEqual([]);
}

test.each([
  { path: "/get-session", table: "session" },
  { path: "/request-password-reset", table: "user" },
])("$path logs only safe metadata when the $table table is unavailable", async ({ path, table }) => {
  const { email, id, token, cookie } = await signUp();
  const output = captureConsole();
  await pg.exec(`ALTER TABLE "${table}" RENAME TO unavailable_fixture`);
  try {
    if (table === "session") {
      expect((await send(path, undefined, cookie)).status).toBe(500);
    } else {
      expect((await send(path, { email })).status).toBe(200);
      expect(after).toHaveBeenCalledTimes(1);
      await after.mock.calls[0][0]();
    }
    const log = output();
    expectRedacted(log, {
      "session token": token,
      email,
      "user id": id,
      "SQL text": `from "${table}"`,
      "Drizzle error message": "Failed query:",
      "database error message": `relation "${table}" does not exist`,
    });
    expect(log).toMatch(/\[Better Auth\] error .*\bError\b.*\b42P01\b/);
  } finally {
    await pg.exec(`ALTER TABLE unavailable_fixture RENAME TO "${table}"`);
  }
});

test("a rejected callback URL is redacted from the origin check log", async () => {
  const callbackURL = "https://untrusted.example.test/callback?token=fixture-callback-value";
  const output = captureConsole();

  const response = await send("/sign-in/email", { email: "fixture@example.test", password, callbackURL });

  expect(response.status).toBe(403);
  expectRedacted(output(), { "callback URL": callbackURL, "callback value": "fixture-callback-value" });
  expect(output()).toContain("[Better Auth] error Invalid callbackURL: [url]");
});

async function signUpWithVerification() {
  const user = await signUp();
  await db.insert(verification).values({
    id: randomUUID(), identifier: randomUUID(), value: user.id, expiresAt: new Date(Date.now() + 60_000),
  });
  return user;
}

test("delete-user checks the password before removing verification rows", async () => {
  const { id, cookie } = await signUpWithVerification();

  const response = await send("/delete-user", { password: "fixture wrong password" }, cookie);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  expect((await pg.query("SELECT id FROM verification WHERE value = $1", [id])).rows).toHaveLength(1);
});

test("failed verification cleanup leaves the account and every dependent row intact", async () => {
  const { email, id, token, cookie } = await signUpWithVerification();
  await db.insert(entries).values({ userId: id, tmdbId: 1, mediaType: "movie", status: "watchlist" });
  await db.insert(searchRateLimit).values({ userId: id, operation: "search", windowStart: Date.now(), count: 1 });
  await pg.exec(`
    CREATE FUNCTION fail_fixture_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'fixture cleanup detail';
    END;
    $$;
    CREATE TRIGGER fail_fixture_cleanup BEFORE DELETE ON verification FOR EACH ROW
    EXECUTE FUNCTION fail_fixture_cleanup();
  `);
  const output = captureConsole();
  try {
    const response = await send("/delete-user", { password }, cookie);
    expect(response.ok, "delete-user succeeded after cleanup failed").toBe(false);

    const { rows } = await pg.query(`SELECT
      (SELECT count(*)::int FROM "user" WHERE id = $1) AS users,
      (SELECT count(*)::int FROM session WHERE user_id = $1) AS sessions,
      (SELECT count(*)::int FROM account WHERE user_id = $1) AS accounts,
      (SELECT count(*)::int FROM entries WHERE user_id = $1) AS entries,
      (SELECT count(*)::int FROM search_rate_limit WHERE user_id = $1) AS rate_limits,
      (SELECT count(*)::int FROM verification WHERE value = $1) AS verifications`, [id]);
    expect(rows).toEqual([{ users: 1, sessions: 1, accounts: 1, entries: 1, rate_limits: 1, verifications: 1 }]);
    expect((await send("/sign-in/email", { email, password })).status).toBe(200);
    expectRedacted(output(), { email, "user id": id, "session token": token, "raised error": "fixture cleanup detail" });
    expect(output()).toMatch(/\[Better Auth\] error .*\bError\b.*\bP0001\b/);
  } finally {
    await pg.exec("DROP TRIGGER fail_fixture_cleanup ON verification; DROP FUNCTION fail_fixture_cleanup();");
  }
});
