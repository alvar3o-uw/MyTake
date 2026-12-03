"use client";

import { createAuthClient } from "better-auth/react";

const client = createAuthClient();

export function signUp({ email, password }: { email: string; password: string }) {
  return client.signUp.email({ email, password, name: email.split("@", 1)[0] });
}

export const signIn = client.signIn.email;
export const signOut = client.signOut;
