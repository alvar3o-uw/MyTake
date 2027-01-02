import { drainAfter } from "./helpers/after";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";

const sendMail = vi.hoisted(() => vi.fn<(message: { text: string }) => Promise<void>>());
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "http://127.0.0.1:3000";
const password = " fixture password ";
let address = 0;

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

function send(path: string, body: object) {
  return POST(new Request(`${origin}/api/auth/${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", "x-forwarded-for": `192.0.2.${++address}` },
    body: JSON.stringify(body),
  }));
}

async function signUp() {
  const email = `${randomUUID()}@example.test`;
  sendMail.mockClear();
  expect((await send("sign-up/email", { email, password, name: "Fixture User" })).status).toBe(200);
  await drainAfter();
  const token = sendMail.mock.lastCall?.[0].text.match(/#token=([^\s]+)/)?.[1];
  expect(token).toBeTruthy();
  return { email, token };
}

test("unconfirmed email, wrong password and unknown email give the same sign-in response", async () => {
  const { email } = await signUp();
  const wrong = await send("sign-in/email", { email, password: "wrong password" });
  const unknown = await send("sign-in/email", { email: "missing@example.test", password });
  const pending = await send("sign-in/email", { email, password });

  for (const response of [wrong, unknown, pending]) {
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(Object.fromEntries(response.headers)).toEqual(Object.fromEntries(wrong.headers));
  }
  expect((await pg.query("SELECT id FROM session")).rows).toEqual([]);
});

test("a confirmed account can sign in and use its session", async () => {
  const { email, token } = await signUp();
  expect((await send("confirm-email", { token, password })).status).toBe(200);
  const response = await send("sign-in/email", { email, password });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ user: { email, emailVerified: true } });
  const cookie = response.headers.getSetCookie()[0].split(";", 1)[0];
  const session = await GET(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }));
  expect(await session.json()).toMatchObject({ user: { email, emailVerified: true } });
});
