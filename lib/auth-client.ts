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
export const deleteUser = client.deleteUser;

/** Who is signed in right now, read from the database rather than the session cookie's cached copy. */
export function getLiveSession() {
  return client.getSession({ query: { disableCookieCache: true } });
}
