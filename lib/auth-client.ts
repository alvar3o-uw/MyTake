"use client";

import { createAuthClient } from "better-auth/react";

const client = createAuthClient();

export function signUp({ email, password }: { email: string; password: string }) {
  return client.signUp.email({ email, password, name: email.split("@", 1)[0] });
}

export const signIn = client.signIn.email;
export const signOut = client.signOut;
export const requestPasswordReset = client.requestPasswordReset;
export const resetPassword = client.resetPassword;
export const changePassword = client.changePassword;
export const deleteUser = client.deleteUser;

/** Confirm an email with its link's token and the password chosen at sign-up (F3b AC5–AC7), our own endpoint, so
 *  through the client's fetch: errors come back as `{ data, error }` like the other calls. */
export function confirmEmail({ token, password }: { token: string; password: string }) {
  return client.$fetch<{ status: "confirmed" | "already-confirmed" }, { code?: string; message?: string }>(
    "/confirm-email", { method: "POST", body: { token, password } },
  );
}

/** Who is signed in right now, read from the database rather than the session cookie's cached copy. */
export function getLiveSession() {
  return client.getSession({ query: { disableCookieCache: true } });
}
