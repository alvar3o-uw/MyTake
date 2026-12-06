import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { expect } from "vitest";
import { user } from "../../lib/db/schema";
import { drainAfter } from "./after";

export async function createSignedInAccount(
  send: (request: Request) => Promise<Response>,
  origin: string,
  db: PgliteDatabase,
  { email = `${randomUUID()}@example.test`, password = "sample8!", headers: extraHeaders }: {
    email?: string;
    password?: string;
    headers?: HeadersInit;
  } = {},
) {
  const headers = new Headers(extraHeaders);
  headers.set("origin", origin);
  headers.set("content-type", "application/json");
  const signUp = await send(new Request(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password, name: "Test User" }),
  }));
  expect(signUp.status).toBe(200);
  await drainAfter();
  const confirmed = await db.update(user).set({ emailVerified: true })
    .where(eq(user.email, email.toLowerCase())).returning({ id: user.id });
  expect(confirmed).toHaveLength(1);

  const response = await send(new Request(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password }),
  }));
  expect(response.status).toBe(200);

  const setCookie = response.headers.getSetCookie().find(
    (value) => /^(?:__Secure-)?better-auth\.session_token=/.test(value),
  );
  if (!setCookie) throw new Error("Test account sign-in did not set a session cookie");

  const { user: signedIn, token } = await response.json() as { user: { id: string }; token: string };
  return { email, password, id: signedIn.id, token, setCookie, cookie: setCookie.split(";", 1)[0] };
}
