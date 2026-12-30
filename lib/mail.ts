import "server-only";

import { lt, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { getDb } from "./db";
import { mailSend } from "./db/schema";

const SMTP_TIMEOUT_MS = 10_000;
const DAILY_MAIL_CAP = 450;
const MAIL_CAP_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAIL_CAP_LOCK = 0x4d41494c;

function mailConfig() {
  const user = process.env.GMAIL_USER?.trim();
  const pass = process.env.GMAIL_APP_PASSWORD?.trim();
  return user && pass ? { user, pass } : null;
}

export function isMailConfigured() {
  return mailConfig() !== null;
}

async function reserveMailSlot() {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${MAIL_CAP_LOCK}::bigint)`);
    const sentAt = Date.now();
    await tx.delete(mailSend).where(lt(mailSend.sentAt, sentAt - MAIL_CAP_WINDOW_MS));
    const count = await tx.$count(mailSend);
    if (count >= DAILY_MAIL_CAP) return false;

    await tx.insert(mailSend).values({ sentAt });
    return true;
  }, { isolationLevel: "read committed" });
}

export async function sendMail(message: { to: string; subject: string; text: string; html: string }) {
  const auth = mailConfig();
  if (!auth) {
    if (process.env.NODE_ENV === "production") {
      console.error("MyTake mail is unavailable");
    } else if (process.env.NODE_ENV === "development") {
      console.info(`MyTake mail\n${message.subject}\n\n${message.text}`);
    }
    return false;
  }

  try {
    if (!(await reserveMailSlot())) {
      console.error("MyTake daily mail cap reached");
      return false;
    }
  } catch {
    console.error("MyTake mail cap check failed");
    return false;
  }

  try {
    const transport = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth,
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
    });
    await transport.sendMail({ from: auth.user, ...message });
    return true;
  } catch {
    console.error("MyTake mail delivery failed");
    return false;
  }
}

function emailLink(url: string, label: string) {
  const href = url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<a href="${href}">${label}</a>`;
}

async function sendAccountLink(to: string, url: string, { subject, label, ignore }: {
  subject: string; label: string; ignore: string;
}) {
  const expiry = "This link works for 1 hour";
  await sendMail({
    to,
    subject,
    text: `${label}:\n${url}\n\n${expiry}.\n${ignore}.`,
    html: `<p>${emailLink(url, label)}</p><p>${expiry}.</p><p>${ignore}.</p>`,
  });
}

export function sendPasswordResetEmail(to: string, url: string) {
  return sendAccountLink(to, url, {
    subject: "Reset your MyTake password",
    label: "Reset your password",
    ignore: "If you didn't ask for this, you can ignore this email",
  });
}

export function sendVerificationEmail(to: string, url: string) {
  return sendAccountLink(to, url, {
    subject: "Confirm your MyTake email",
    label: "Confirm your email",
    ignore: "If you didn't sign up for MyTake, you can ignore this email",
  });
}

export async function sendAccountExistsEmail(to: string, signInUrl: string, forgotPasswordUrl: string) {
  const signIn = "Sign in";
  const reset = "Reset your password";
  const ignore = "If this wasn't you, you can ignore this email.";
  await sendMail({
    to,
    subject: "You already have a MyTake account",
    text: `${signIn}:\n${signInUrl}\n\n${reset}:\n${forgotPasswordUrl}\n\n${ignore}`,
    html: `<p>${emailLink(signInUrl, signIn)}</p><p>${emailLink(forgotPasswordUrl, reset)}</p><p>${ignore}</p>`,
  });
}

export async function sendPasswordChangedEmail(to: string, changedAt: Date, source: "reset" | "change" = "reset") {
  const changed = `Your MyTake password was changed at ${changedAt.toISOString()} (UTC).`;
  const sessions = source === "change" ? "We signed you out on your other devices." : "We signed you out everywhere.";
  const help = "If this wasn't you, reset your password and reply to this email.";
  await sendMail({
    to,
    subject: "Your MyTake password was changed",
    text: `${changed}\n${sessions}\n\n${help}`,
    html: `<p>${changed} ${sessions}</p><p>${help}</p>`,
  });
}
