import { randomUUID } from "node:crypto";
import { expect } from "vitest";

export async function createSignedInAccount(
  send: (request: Request) => Promise<Response>,
  origin: string,
  { email = `${randomUUID()}@example.test`, password = "sample8!", headers: extraHeaders }: {
    email?: string;
    password?: string;
    headers?: HeadersInit;
  } = {},
) {
  const headers = new Headers(extraHeaders);
  headers.set("origin", origin);
  headers.set("content-type", "application/json");
  const response = await send(new Request(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password, name: "Test User" }),
  }));
  expect(response.status).toBe(200);

  const setCookie = response.headers.getSetCookie().find(
    (value) => /^(?:__Secure-)?better-auth\.session_token=/.test(value),
  );
  if (!setCookie) throw new Error("Test account sign-up did not set a session cookie");

  const { user, token } = await response.json() as { user: { id: string }; token: string };
  return { email, password, id: user.id, token, setCookie, cookie: setCookie.split(";", 1)[0] };
}
