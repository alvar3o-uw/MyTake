import { drainAfter } from "./helpers/after";
import { randomBytes } from "node:crypto";
import { mailSend } from "../lib/db/schema";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import { createSignedInAccount } from "./helpers/session";

const { sendMail } = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TEST", "false");
  return { sendMail: vi.fn<(message: { to: string; subject: string; text: string; html: string }) => Promise<void>>() };
});
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const pg = new PGlite();
const db = drizzle(pg);
const changedSubject = "Your MyTake password was changed";
const origin = "https://mytake.example.test";
let address = 0;
beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
});


afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pg.close();
  vi.unstubAllEnvs();
});


async function account() {
  const ip = `192.0.2.${++address}`;
  const fixture = await createSignedInAccount(POST, origin, db, { headers: { "x-forwarded-for": ip } });
  const { email } = fixture;
  let { cookie, password } = fixture;

  async function post(path: string, body: object) {
    sendMail.mockClear();
    const response = await POST(new Request(`${origin}/api/auth/${path}`, {
      method: "POST",
      headers: { origin, cookie, "x-forwarded-for": ip, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    expect(response.status).toBe(200);
    await drainAfter();
    return response;
  }

  async function change() {
    const newPassword = `${password}x`;
    const response = await post("change-password", { currentPassword: password, newPassword });
    cookie = response.headers.getSetCookie().find((value) => value.includes("session_token="))!.split(";")[0];
    password = newPassword;
  }

  function expectMail(subject: string) {
    expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email, subject }));
  }

  async function reachLimit() {
    for (let i = 0; i < 3; i++) {
      await change();
      expectMail(changedSubject);
    }
  }

  return { email, post, change, expectMail, reachLimit };
}

test("AC1 four changes succeed and only the first three use daily mail slots", async () => {
  const user = await account();
  await user.reachLimit();
  const reserved = await db.$count(mailSend);
  await user.change();
  expect.soft(sendMail).not.toHaveBeenCalled();
  expect(await db.$count(mailSend)).toBe(reserved);
});

test("AC2 notices resume one hour after the first notice", async () => {
  const user = await account();
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  await user.reachLimit();
  vi.setSystemTime(start + 3_599_999);
  await user.change();
  expect.soft(sendMail).not.toHaveBeenCalled();
  vi.setSystemTime(start + 3_600_000);
  await user.change();
  user.expectMail(changedSubject);
});

test("AC3 other accounts, confirmation and password reset mail have separate limits", async () => {
  const a = await account();
  const b = await account();
  await a.reachLimit();
  await b.change();
  b.expectMail(changedSubject);
  await a.post("sign-up/email", { email: a.email, password: "fixture password", name: "Test User" });
  a.expectMail("You already have a MyTake account");
  await a.post("request-password-reset", { email: a.email });
  a.expectMail("Reset your MyTake password");
  const link = sendMail.mock.lastCall![0].text.match(/https?:\/\/\S+/)![0];
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
  await a.post("reset-password", { token, newPassword: "fixture reset password" });
  a.expectMail(changedSubject);
});

test("AC4 a counter failure allows the change and skips mail without logging an address", async () => {
  const user = await account();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await pg.exec("ALTER TABLE search_rate_limit RENAME TO unavailable_search_rate_limit");
  try {
    await user.change();
    expect.soft(sendMail).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls.flat().join(" ")).not.toContain("@");
  } finally {
    await pg.exec("ALTER TABLE unavailable_search_rate_limit RENAME TO search_rate_limit");
  }
});
