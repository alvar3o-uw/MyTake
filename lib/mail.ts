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

async function sendMail(message: { to: string; subject: string; text: string; html: string }) {
  const auth = mailConfig();
  if (!auth) {
    if (process.env.NODE_ENV === "production") {
      console.error("MyTake mail is unavailable");
    } else {
      console.info(`MyTake mail to ${message.to}\n${message.subject}\n\n${message.text}`);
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

export function sendPasswordResetEmail(to: string, url: string) {
  const expiry = "This link works for 1 hour";
  const ignore = "If you didn't ask for this, you can ignore this email";
  const href = url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return sendMail({
    to,
    subject: "Reset your MyTake password",
    text: `Reset your password:\n${url}\n\n${expiry}.\n${ignore}.`,
    html: `<p><a href="${href}">Reset your password</a></p><p>${expiry}.</p><p>${ignore}.</p>`,
  });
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
