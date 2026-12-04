import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getDb } from "./db";
import * as schema from "./db/schema";

function createAuth() {
  const { BETTER_AUTH_URL: baseURL, BETTER_AUTH_SECRET: secret } = process.env;
  if (!baseURL || !secret) throw new Error("BETTER_AUTH_URL and BETTER_AUTH_SECRET are required");

  return betterAuth({
    baseURL,
    secret,
    trustedOrigins: [new URL(baseURL).origin],
    database: drizzleAdapter(getDb(), { provider: "pg", schema, transaction: true }),
    emailAndPassword: { enabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } },
    rateLimit: { storage: "database" },
    disabledPaths: [
      "/account-info",
      "/callback/:id",
      "/change-email",
      "/change-password",
      "/delete-user",
      "/delete-user/callback",
      "/error",
      "/get-access-token",
      "/link-social",
      "/list-accounts",
      "/list-sessions",
      "/ok",
      "/refresh-token",
      "/request-password-reset",
      "/reset-password",
      "/reset-password/:token",
      "/revoke-other-sessions",
      "/revoke-session",
      "/revoke-sessions",
      "/send-verification-email",
      "/sign-in/social",
      "/unlink-account",
      "/update-session",
      "/update-user",
      "/verify-email",
      "/verify-password",
    ],
    plugins: [{
      id: "disable-unused-auth-callbacks",
      async onRequest(request, context) {
        // Better Auth 1.7.29 compares disabledPaths literally.
        const basePath = new URL(context.baseURL).pathname.replace(/\/+$/, "");
        const path = new URL(request.url).pathname;
        if (path.startsWith(`${basePath}/callback/`) || path.startsWith(`${basePath}/reset-password/`)) {
          return { response: new Response("Not Found", { status: 404 }) };
        }
      },
    }],
  });
}

let auth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  return (auth ??= createAuth());
}
