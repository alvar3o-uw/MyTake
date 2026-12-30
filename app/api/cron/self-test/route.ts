import { and, eq } from "drizzle-orm";
import { saveEntryField } from "../../../../lib/dal";
import { getDb } from "../../../../lib/db";
import { entries } from "../../../../lib/db/schema";
import { sendMail } from "../../../../lib/mail";
import { formatRating } from "../../../../lib/rating-input";
import { readSession } from "../../../../lib/session";
import { authorized, noStore } from "../auth";
import { report } from "../report";

export const maxDuration = 90;

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401, headers: noStore });

  try {
    const active = await readSession({ headers: request.headers, query: { disableRefresh: true } });
    if (!active || active.user.email !== process.env.SELF_TEST_EMAIL?.trim().toLowerCase()) {
      return new Response(null, { status: 403, headers: noStore });
    }

    const db = getDb();
    const owned = eq(entries.userId, active.user.id);
    const [entry] = await db.select({ id: entries.id, rating: entries.rating }).from(entries)
      .where(and(owned, eq(entries.status, "watched"))).limit(1);
    if (entry) {
      const rating = entry.rating === 80 ? 81 : 80;
      const saved = await saveEntryField(entry.id, "rating", formatRating(rating));
      if (saved.ok) {
        const [stored] = await db.select({ rating: entries.rating }).from(entries)
          .where(and(owned, eq(entries.id, entry.id)));
        if (stored?.rating === rating) return new Response(null, { status: 204, headers: noStore });
      }
    }
  } catch {
    // Keep database and session details private.
  }
  return new Response(null, { status: 500, headers: noStore });
}

// Five sequential 15s steps, then three parallel reports (two 5s attempts each): 85s at most.
async function attempt<T>(work: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const deadline = new Promise<undefined>(resolve => {
    controller.signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } catch {
    // Errors can contain credentials or private data.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function post(path: string, headers: Record<string, string>, body?: string) {
  return attempt(signal => {
    const url = new URL(path, process.env.BETTER_AUTH_URL);
    return fetch(url, {
      method: "POST", redirect: "error", signal,
      headers: { origin: url.origin, "content-type": "application/json", ...headers },
      body,
    });
  });
}

async function testAccount() {
  const email = process.env.SELF_TEST_EMAIL?.trim();
  const password = process.env.SELF_TEST_PASSWORD;
  const save = "not tested: sign-in failed";
  if (!email || !password) return { signIn: "missing credentials", save } as const;

  const response = await post("/api/auth/sign-in/email", {}, JSON.stringify({ email, password }));
  const cookie = response?.ok && response.headers.getSetCookie().find(value =>
    /^(?:__Secure-)?better-auth\.session_token=.+/.test(value))?.split(";", 1)[0];
  if (!cookie) return { signIn: "sign-in failed", save } as const;

  const checkSession = () => attempt(() => readSession({
    headers: new Headers({ cookie }), query: { disableRefresh: true },
  }));
  const active = await checkSession();
  const signedIn = active?.user.email === email.toLowerCase();
  const saved = signedIn && await post("/api/cron/self-test", {
    cookie, authorization: `Bearer ${process.env.CRON_SECRET}`,
  });
  await post("/api/auth/sign-out", { cookie }, "{}");
  const remaining = await checkSession();
  if (!signedIn) return { signIn: "sign-in failed", save } as const;
  return {
    signIn: remaining === null ? "success" : "sign-out failed",
    save: saved && saved.status === 204 ? "success" : "save failed",
  } as const;
}

async function testEmail() {
  const to = process.env.GMAIL_USER?.trim();
  const text = "MyTake nightly self-test";
  return !!to && sendMail({ to, subject: text, text, html: `<p>${text}</p>` });
}

export async function GET(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401, headers: noStore });

  const [{ signIn, save }, email] = await Promise.all([
    testAccount(),
    attempt(testEmail).then(Boolean),
  ]);
  await Promise.all([
    report("mytake-sign-in", signIn),
    report("mytake-save", save),
    report("mytake-email", email ? "success" : "email failed"),
  ]);
  return Response.json({ signIn: signIn === "success", save: save === "success", email }, { headers: noStore });
}
