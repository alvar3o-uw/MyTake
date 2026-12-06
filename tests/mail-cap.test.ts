import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  sendAccountExistsEmail, sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail,
} from "../lib/mail";

const { createTransport, sendMail } = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport } }));

const recipient = "recipient@example.test";
const link = "https://mytake.example.test/confirm-email#token=fixture-confirm-token";
const now = Date.parse("2026-01-02T23:59:59.999Z");
const dayMs = 24 * 60 * 60 * 1000;
let pg: PGlite;
let db: PgliteDatabase;

beforeEach(async () => {
  pg = new PGlite();
  db = drizzle(pg);
  await migrate(db, { migrationsFolder: "drizzle" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  createTransport.mockReset().mockReturnValue({ sendMail });
  sendMail.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await pg.close();
});

test("AC10 all four SMTP email types count toward 450, even across UTC midnight", async () => {
  for (let i = 0; i < 447; i++) await sendVerificationEmail(recipient, link);
  await sendAccountExistsEmail(
    "existing@example.test", "https://mytake.example.test/sign-in", "https://mytake.example.test/forgot-password",
  );
  await sendPasswordResetEmail("reset@example.test", "https://mytake.example.test/reset-password#token=fixture-reset-token");
  await sendPasswordChangedEmail("changed@example.test", new Date(now));
  expect(sendMail).toHaveBeenCalledTimes(450);
  expect(console.error).not.toHaveBeenCalled();

  vi.setSystemTime(now + 1);
  await sendVerificationEmail(recipient, link);
  expect(sendMail).toHaveBeenCalledTimes(450);
  expect(createTransport).toHaveBeenCalledTimes(450);
  expect(console.error).toHaveBeenCalledExactlyOnceWith("MyTake daily mail cap reached");
  expect(console.info).not.toHaveBeenCalled();
});

test("AC10 the cap prunes rows older than 24 hours and lets mail through again", async () => {
  await pg.query(
    "INSERT INTO mail_send (id, sent_at) SELECT 'slot-' || slot, $1 FROM generate_series(1, 450) AS slot",
    [now - dayMs + 1],
  );
  await sendVerificationEmail(recipient, link);
  expect(sendMail).not.toHaveBeenCalled();

  vi.setSystemTime(now + 2);
  await sendVerificationEmail(recipient, link);
  expect(sendMail).toHaveBeenCalledTimes(1);
  const { rows } = await pg.query("SELECT sent_at::text FROM mail_send");
  expect(rows).toEqual([{ sent_at: String(now + 2) }]);
});

test("AC10 a database error blocks SMTP and logs a single redacted message", async () => {
  vi.stubEnv("NODE_ENV", "test");
  await pg.exec("DROP TABLE IF EXISTS mail_send");

  await sendVerificationEmail(recipient, link);
  expect(createTransport).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledExactlyOnceWith("MyTake mail cap check failed");
  expect(console.info).not.toHaveBeenCalled();
});

test("AC10 a failed SMTP attempt still costs a slot with only an id and send time", async () => {
  sendMail.mockRejectedValueOnce(new Error("fixture SMTP failure"));

  await sendVerificationEmail(recipient, link);
  expect(sendMail).toHaveBeenCalledTimes(1);
  const { rows } = await pg.query("SELECT to_jsonb(mail_send) AS slot FROM mail_send");
  expect(rows).toEqual([{ slot: { id: expect.any(String), sent_at: now } }]);
});

test("AC10 development console mode prints more than 450 messages and creates no slots", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("GMAIL_USER", undefined);
  vi.stubEnv("GMAIL_APP_PASSWORD", undefined);

  for (let i = 0; i < 451; i++) await sendVerificationEmail(recipient, link);
  expect(console.info).toHaveBeenCalledTimes(451);
  expect(console.error).not.toHaveBeenCalled();
  expect(createTransport).not.toHaveBeenCalled();
  const { rows } = await pg.query("SELECT id FROM mail_send");
  expect(rows).toEqual([]);
});
