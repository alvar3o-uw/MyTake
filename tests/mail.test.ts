import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import {
  isMailConfigured, sendAccountExistsEmail, sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail,
} from "../lib/mail";

const { createTransport, sendMail } = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport } }));

const pg = new PGlite();
const db = drizzle(pg);
const sender = "mailer@example.test";
const recipient = "recipient@example.test";
const appPassword = "unused fixture";
const token = "fixture-reset-token";
const link = `https://mytake.example.test/reset-password#token=${token}`;
const confirmLink = "https://mytake.example.test/confirm-email#token=fixture-confirm-token";
const signInUrl = "https://mytake.example.test/sign-in";
const forgotPasswordUrl = "https://mytake.example.test/forgot-password";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("GMAIL_USER", sender);
  vi.stubEnv("GMAIL_APP_PASSWORD", appPassword);
  sendMail.mockReset().mockResolvedValue(undefined);
  createTransport.mockReset().mockReturnValue({ sendMail });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pg.close();
});

test("Gmail SMTP uses implicit TLS, a bounded connection, and both plain and HTML reset messages with only the fragment link", async () => {
  expect(isMailConfigured()).toBe(true);
  await sendPasswordResetEmail(recipient, link);
  expect(createTransport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    host: "smtp.gmail.com", port: 465, secure: true, auth: { user: sender, pass: appPassword },
  }));
  const options = createTransport.mock.lastCall![0];
  for (const field of ["connectionTimeout", "greetingTimeout", "socketTimeout"]) {
    expect(options[field]).toBeGreaterThan(0);
    expect(options[field]).toBeLessThanOrEqual(10_000);
  }
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    from: sender, to: recipient, subject: "Reset your MyTake password",
  }));
  const [{ text, html }] = sendMail.mock.lastCall!;
  for (const part of [text, html]) {
    expect(part).toContain("This link works for 1 hour");
    expect(part).toContain("If you didn't ask for this, you can ignore this email");
    expect(part.split(link)).toHaveLength(2);
    expect(part.match(/https?:\/\//g)).toHaveLength(1);
  }
  expect(html).toContain(`href="${link}"`);
  expect(html).not.toMatch(/<(?:img|script|iframe)\b/i);
});

test("the password change notice gives the UTC time, sign-out status and reply instruction", async () => {
  const changedAt = new Date("2026-01-02T03:04:05Z");
  await sendPasswordChangedEmail(recipient, changedAt);
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    from: sender, to: recipient, subject: "Your MyTake password was changed",
  }));
  const [{ text, html }] = sendMail.mock.lastCall!;
  for (const part of [text, html]) {
    expect(part).toContain(changedAt.toISOString());
    expect(part.toLowerCase()).toContain("we signed you out everywhere");
    expect(part.toLowerCase()).toContain("if this wasn't you, reset your password and reply to this email");
  }
});

test("AC8 the signed-in change notice differs from the reset notice in text and HTML", async () => {
  const changedAt = new Date("2026-01-02T03:04:05Z");
  await sendPasswordChangedEmail(recipient, changedAt);
  await sendPasswordChangedEmail(recipient, changedAt, "change");
  expect(sendMail).toHaveBeenCalledTimes(2);
  const [[reset], [change]] = sendMail.mock.calls;
  for (const part of ["text", "html"]) {
    expect(reset[part]).toContain("We signed you out everywhere.");
    expect(change[part]).toContain("We signed you out on your other devices.");
  }
});

test("the confirmation email has one fragment link in plain text and HTML, and no tracking", async () => {
  await sendVerificationEmail(recipient, confirmLink);
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    from: sender, to: recipient, subject: "Confirm your MyTake email",
  }));
  const [{ text, html }] = sendMail.mock.lastCall!;
  for (const part of [text, html]) {
    expect(part).toContain("This link works for 1 hour");
    expect(part).toContain("If you didn't sign up for MyTake, you can ignore this email");
    expect(part.split(confirmLink)).toHaveLength(2);
    expect(part.match(/https?:\/\//g)).toHaveLength(1);
  }
  expect(html).toContain(`href="${confirmLink}"`);
  expect(html).not.toMatch(/<(?:img|script|iframe)\b/i);

  await sendVerificationEmail(recipient, `${confirmLink}&x="<tag>"`);
  expect(sendMail.mock.lastCall![0].html).toContain(`href="${confirmLink}&amp;x=&quot;&lt;tag&gt;&quot;"`);
});

test("the existing-account email has two links in both parts and no tracking", async () => {
  await sendAccountExistsEmail(recipient, signInUrl, forgotPasswordUrl);
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    from: sender, to: recipient, subject: "You already have a MyTake account",
  }));
  const [{ text, html }] = sendMail.mock.lastCall!;
  for (const part of [text, html]) {
    expect(part).toContain("If this wasn't you, you can ignore this email");
    expect(part.split(signInUrl)).toHaveLength(2);
    expect(part.split(forgotPasswordUrl)).toHaveLength(2);
    expect(part.match(/https?:\/\//g)).toHaveLength(2);
  }
  expect(html).toContain(`href="${signInUrl}"`);
  expect(html).toContain(`href="${forgotPasswordUrl}"`);
  expect(html).not.toMatch(/<(?:img|script|iframe)\b/i);
});

test.each([
  {
    subject: "Confirm your MyTake email",
    links: [confirmLink],
    send: () => sendVerificationEmail(recipient, confirmLink),
  },
  {
    subject: "You already have a MyTake account",
    links: [signInUrl, forgotPasswordUrl],
    send: () => sendAccountExistsEmail(recipient, signInUrl, forgotPasswordUrl),
  },
])("development prints $subject and its links without the recipient", async ({ subject, links, send }) => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("GMAIL_USER", undefined);
  vi.stubEnv("GMAIL_APP_PASSWORD", undefined);
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  await send();
  const output = info.mock.calls.flat().join(" ");
  expect(output).toContain(subject);
  for (const url of links) expect(output).toContain(url);
  expect(output).not.toContain(recipient);
  expect(createTransport).not.toHaveBeenCalled();
});

test("development prints the reset email and its link with no SMTP configuration", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("GMAIL_USER", undefined);
  vi.stubEnv("GMAIL_APP_PASSWORD", undefined);
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  await sendPasswordResetEmail(recipient, link);
  expect(info.mock.calls.flat().join(" ")).toContain(link);
  expect(info.mock.calls.flat().join(" ")).toContain("Reset your MyTake password");
  expect(createTransport).not.toHaveBeenCalled();
});

test.each(["GMAIL_USER", "GMAIL_APP_PASSWORD"])("production fails closed when %s is blank", async (missing) => {
  vi.stubEnv(missing, " ");
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(isMailConfigured()).toBe(false);
  await sendPasswordResetEmail(recipient, link);
  expect(createTransport).not.toHaveBeenCalled();
  expect(info).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledExactlyOnceWith(expect.any(String));
  expect(error.mock.calls[0][0]).not.toContain(link);
});

test("SMTP failures log a redacted message even if the error contains mail details", async () => {
  sendMail.mockRejectedValueOnce(new Error(`${sender} ${recipient} ${appPassword} ${link}`));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await sendPasswordResetEmail(recipient, link);
  expect(error).toHaveBeenCalledExactlyOnceWith(expect.any(String));
  for (const detail of [sender, recipient, appPassword, token, link]) {
    expect(error.mock.calls[0][0]).not.toContain(detail);
  }
});
