import "./helpers/after";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import { getAuth } from "../lib/auth";
import { getAccount, getSignedInEmail } from "../lib/dal";
import { session } from "../lib/db/schema";
import { createSignedInAccount } from "./helpers/session";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/mail", () => ({ isMailConfigured: () => true, sendVerificationEmail: vi.fn() }));

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
const requestHeaders = new Headers();

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  await migrate(db, { migrationsFolder: "drizzle" });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

test("the confirm page reads an aged session's email without extending its expiry", async () => {
  const { email, token, cookie } = await createSignedInAccount(POST, origin, db);
  const { updateAge, expiresIn } = (await getAuth().$context).sessionConfig;
  const aged = new Date(Date.now() - (updateAge + 60) * 1000);
  const expiresAt = new Date(aged.getTime() + expiresIn * 1000);
  const match = eq(session.token, token);
  await db.update(session).set({ createdAt: aged, updatedAt: aged, expiresAt }).where(match);
  requestHeaders.set("cookie", cookie);

  expect(await getSignedInEmail()).toBe(email);
  const [afterConfirmRead] = await db.select().from(session).where(match);
  expect(afterConfirmRead.expiresAt).toEqual(expiresAt);

  expect(await getAccount()).toEqual({ email });
  const [afterAccountRead] = await db.select().from(session).where(match);
  expect(afterAccountRead.expiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());
});
