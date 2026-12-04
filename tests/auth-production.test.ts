import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, expect, test, vi } from "vitest";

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
  await migrate(db, { migrationsFolder: "drizzle" });
  vi.useFakeTimers({ toFake: ["Date"] });

  const login = { email: `${randomUUID()}@example.test`, password: "sample8!" };
  const address = "192.0.2.10";
  const signUp = await loadAuthRoute();
  const created = await signUp.POST(authRequest("/sign-up/email", address, { ...login, name: "Test User" }));
  expect(created.status).toBe(200);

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
