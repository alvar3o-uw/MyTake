import "./helpers/no-smtp";
import { drainAfter, tasks } from "./helpers/after";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
});
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "https://mytake.example.test";
const runtimeUrl = "postgresql://localhost/mytake";
const migrationUrl = "postgresql://localhost/mytake_migrations";
const pg = new PGlite();
const db = drizzle(pg);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await pg.close();
});

function authRequest(path: string, address: string, body: object) {
  return new Request(`${origin}/api/auth${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", "x-forwarded-for": address },
    body: JSON.stringify(body),
  });
}

async function loadAuthRoute() {
  vi.resetModules();
  return import("../app/api/auth/[...all]/route");
}

test("sign-in limits follow x-forwarded-for across auth instances sharing a database", async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  vi.useFakeTimers({ toFake: ["Date"] });

  const login = { email: `${randomUUID()}@example.test`, password: "sample8!" };
  const address = "192.0.2.10";
  const signUp = await loadAuthRoute();
  const created = await signUp.POST(authRequest("/sign-up/email", address, { ...login, name: "Test User" }));
  expect(created.status).toBe(200);
  await drainAfter();
  await pg.query('UPDATE "user" SET email_verified = true WHERE email = $1', [login.email]);

  for (let attempt = 0; attempt < 3; attempt++) {
    const instance = await loadAuthRoute();
    const response = await instance.POST(authRequest("/sign-in/email", address, { ...login, password: "incorrect" }));
    expect(response.status).toBe(401);
  }

  const instance = await loadAuthRoute();
  expect((await instance.POST(authRequest("/sign-in/email", address, login))).status).toBe(429);
  expect((await instance.POST(authRequest("/sign-in/email", "192.0.2.11", login))).status).toBe(200);

  // The database must hold the shared count even if the runner caches Better Auth across imports.
  await expect(pg.query('SELECT count FROM "rate_limit" WHERE count = 3'))
    .resolves.toMatchObject({ rows: [{ count: 3 }] });
});

test("sign-up allows 10 per hour per IP", async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  vi.useFakeTimers({ toFake: ["Date"] });

  const existing = `${randomUUID()}@example.test`;
  const name = "Test User";
  const address = "192.0.2.13";
  await pg.query('INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
    [randomUUID(), name, existing]);
  const route = await loadAuthRoute();
  const signUp = (ip: string, email: string) =>
    route.POST(authRequest("/sign-up/email", ip, { email, password: "sample8!", name }));

  for (let attempt = 0; attempt < 10; attempt++) {
    const email = attempt % 2 ? existing : `${randomUUID()}@example.test`;
    expect((await signUp(address, email)).status).toBe(200);
    vi.setSystemTime(Date.now() + 60_000);
  }

  const scheduled = tasks.length;
  const blocked = await signUp(address, existing);
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("x-retry-after")).toBe("3540");
  expect(tasks).toHaveLength(scheduled);
  expect(scheduled).toBe(10);
  expect((await signUp("192.0.2.14", existing)).status).toBe(200);
  expect(tasks).toHaveLength(11);
});

test.each(["GMAIL_USER", "GMAIL_APP_PASSWORD"])("sign-up fails closed without mail settings (%s)", async (missing) => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", undefined);
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  const configured = process.env[missing];
  vi.stubEnv(missing, undefined);

  const login = { email: `${randomUUID()}@example.test`, password: "sample8!" };
  const signup = () => authRequest("/sign-up/email", "192.0.2.12", { ...login, name: "Test User" });
  const route = await loadAuthRoute();
  expect((await route.POST(signup())).status).toBe(503);

  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv(missing, configured);
  expect((await route.POST(signup())).status).toBe(200);
  await drainAfter();
  await pg.query('UPDATE "user" SET email_verified = true WHERE email = $1', [login.email]);
  vi.stubEnv(missing, undefined);
  const signedIn = await route.POST(authRequest("/sign-in/email", "192.0.2.12", login));
  expect(signedIn.status).toBe(200);
  expect(signedIn.headers.getSetCookie()).toEqual(expect.arrayContaining([
    expect.stringMatching(/^__Secure-better-auth\.session_token=/),
  ]));
});

test.each([
  { unpooled: migrationUrl, expected: migrationUrl },
  { unpooled: undefined, expected: runtimeUrl },
  { unpooled: "", expected: runtimeUrl },
])("Drizzle migrations resolve to $expected with DATABASE_URL_UNPOOLED=$unpooled", async ({ unpooled, expected }) => {
  vi.stubEnv("DATABASE_URL_UNPOOLED", unpooled);
  vi.stubEnv("DATABASE_URL", runtimeUrl);
  vi.resetModules();

  const { default: config } = await import("../drizzle.config");
  expect(config.dbCredentials).toEqual({ url: expected });
});

test("the runtime Neon pool uses DATABASE_URL, bounds connections and handles idle socket errors", async () => {
  vi.stubEnv("DATABASE_URL_UNPOOLED", migrationUrl);
  vi.stubEnv("DATABASE_URL", runtimeUrl);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { getDb } = await vi.importActual<typeof import("../lib/db")>("../lib/db");
  const runtime = getDb();
  if (!("$client" in runtime) || !(runtime.$client instanceof Pool)) {
    throw new Error("Expected the runtime database to use a Neon Pool");
  }

  const pool = runtime.$client;
  try {
    expect(pool.options.connectionString).toBe(runtimeUrl);
    expect.soft(pool.options.max).toBeGreaterThan(0);
    expect.soft(pool.options.max).toBeLessThanOrEqual(10);
    expect.soft(pool.options.idleTimeoutMillis).toBeGreaterThan(0);
    expect.soft(pool.options.idleTimeoutMillis).toBeLessThanOrEqual(5000);
    expect.soft(() => pool.emit("error", new Error("Idle socket closed"))).not.toThrow();
  } finally {
    await pool.end();
  }
});
