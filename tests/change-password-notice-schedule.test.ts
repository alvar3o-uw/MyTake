import "./helpers/no-smtp";
import { after } from "./helpers/after";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";
import { createSignedInAccount } from "./helpers/session";

vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "https://mytake.example.test";
const pg = new PGlite();
const db = drizzle(pg);

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

test("change-password returns 200 with a replacement session when notice scheduling throws", async ({ onTestFinished }) => {
  const { email, password, id, cookie } = await createSignedInAccount(POST, origin, db);
  const newPassword = "fixture replacement password";
  const headers = { origin, "content-type": "application/json", "x-forwarded-for": "192.0.2.1" };
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => { log.mockRestore(); });
  const rejectNotice = vi.fn(() => { throw new Error(`Scheduler failed for ${email} with ${newPassword}`); });
  after.mockImplementationOnce(rejectNotice);

  const response = await POST(new Request(`${origin}/api/auth/change-password`, {
    method: "POST",
    headers: { ...headers, cookie },
    body: JSON.stringify({ currentPassword: password, newPassword }),
  }));

  expect(rejectNotice).toHaveBeenCalledTimes(1);
  const signIn = await POST(new Request(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password: newPassword }),
  }));
  expect(signIn.status).toBe(200);
  expect(response.status).toBe(200);

  const setCookie = response.headers.getSetCookie().find((value) => value.startsWith("__Secure-better-auth.session_token="));
  expect(setCookie).toMatch(/^[^=]+=[^;]+;.*\bHttpOnly\b.*\bSecure\b/);
  const session = await GET(new Request(`${origin}/api/auth/get-session`, {
    headers: { cookie: setCookie!.split(";", 1)[0] },
  }));
  const { token } = await response.json();
  expect(await session.json()).toMatchObject({ user: { id }, session: { token } });
  expect(log).toHaveBeenCalledExactlyOnceWith("MyTake password change notice scheduling failed");
});
