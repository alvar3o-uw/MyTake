import "server-only";

import nodemailer from "nodemailer";

const SMTP_TIMEOUT_MS = 10_000;

function mailConfig() {
  const user = process.env.GMAIL_USER?.trim();
  const pass = process.env.GMAIL_APP_PASSWORD?.trim();
  return user && pass ? { user, pass } : null;
}

export function isMailConfigured() {
  return mailConfig() !== null;
}

async function sendMail(message: { to: string; subject: string; text: string; html: string }, { logBody = true } = {}) {
  const auth = mailConfig();
  if (!auth) {
    if (process.env.NODE_ENV === "production") {
      console.error("MyTake mail is unavailable");
    } else if (process.env.NODE_ENV === "development") {
      console.info(logBody ? `MyTake mail\n${message.subject}\n\n${message.text}` : `MyTake mail\n${message.subject}`);
    }
    return;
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
  } catch {
    console.error("MyTake mail delivery failed");
  }
}

function emailLink(url: string, label: string) {
  const href = url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<a href="${href}">${label}</a>`;
}

function sendAccountLink(to: string, url: string, { subject, label, ignore, logBody }: {
  subject: string; label: string; ignore: string; logBody?: boolean;
}) {
  const expiry = "This link works for 1 hour";
  return sendMail({
    to,
    subject,
    text: `${label}:\n${url}\n\n${expiry}.\n${ignore}.`,
    html: `<p>${emailLink(url, label)}</p><p>${expiry}.</p><p>${ignore}.</p>`,
  }, { logBody });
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
    logBody: false,
  });
}

export function sendAccountExistsEmail(to: string, signInUrl: string, forgotPasswordUrl: string) {
  const signIn = "Sign in";
  const reset = "Reset your password";
  const ignore = "If this wasn't you, you can ignore this email.";
  return sendMail({
    to,
    subject: "You already have a MyTake account",
    text: `${signIn}:\n${signInUrl}\n\n${reset}:\n${forgotPasswordUrl}\n\n${ignore}`,
    html: `<p>${emailLink(signInUrl, signIn)}</p><p>${emailLink(forgotPasswordUrl, reset)}</p><p>${ignore}</p>`,
  }, { logBody: false });
}

export function sendPasswordChangedEmail(to: string, changedAt: Date) {
  const changed = `Your MyTake password was changed at ${changedAt.toISOString()} (UTC).`;
  const sessions = "We signed you out everywhere.";
  const help = "If this wasn't you, reset your password and reply to this email.";
  return sendMail({
    to,
    subject: "Your MyTake password was changed",
    text: `${changed}\n${sessions}\n\n${help}`,
    html: `<p>${changed} ${sessions}</p><p>${help}</p>`,
  });
}
