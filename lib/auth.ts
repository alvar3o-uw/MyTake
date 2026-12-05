import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthEndpoint, requestPasswordReset } from "better-auth/api";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import { getDb } from "./db";
import * as schema from "./db/schema";
import { sendPasswordChangedEmail, sendPasswordResetEmail } from "./mail";
import { countAccountOperation } from "./rate-limit";

const RESET_WINDOW_SECONDS = 3_600;
type Scheduler = (task: () => Promise<void>) => void;

export function createAuth(schedule: Scheduler = after) {
  const { BETTER_AUTH_URL: baseURL, BETTER_AUTH_SECRET: secret } = process.env;
  if (!baseURL || !secret) throw new Error("BETTER_AUTH_URL and BETTER_AUTH_SECRET are required");

  return betterAuth({
    baseURL,
    secret,
    trustedOrigins: [new URL(baseURL).origin],
    database: drizzleAdapter(getDb(), { provider: "pg", schema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      resetPasswordTokenExpiresIn: RESET_WINDOW_SECONDS,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        const url = new URL("/reset-password", baseURL);
        url.hash = new URLSearchParams({ token }).toString();
        schedule(() => sendPasswordResetEmail(user.email, url.href));
      },
      async onPasswordReset({ user }) {
        const changedAt = new Date();
        try {
          await getDb().delete(schema.verification).where(eq(schema.verification.value, user.id));
        } catch {
          console.error("MyTake password reset verification cleanup failed");
        }
        schedule(() => sendPasswordChangedEmail(user.email, changedAt));
      },
    },
    user: {
      deleteUser: {
        enabled: true,
        async afterDelete(user) {
          try {
            await getDb().delete(schema.verification).where(eq(schema.verification.value, user.id));
          } catch {
            console.error("MyTake account deletion verification cleanup failed");
          }
        },
      },
    },
    verification: { storeIdentifier: "hashed" },
    databaseHooks: {
      verification: {
        create: {
          async before(verification, context) {
            if (context?.path !== requestPasswordReset.path) return;
            const { count } = await countAccountOperation(verification.value, "password-reset", RESET_WINDOW_SECONDS * 1000);
            if (count > 3) return false;
          },
        },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } },
    rateLimit: {
      storage: "database",
      customRules: {
        "/request-password-reset": { window: 60, max: 10 },
        "/delete-user": { window: 60, max: 5 },
      },
    },
    disabledPaths: [
      "/account-info",
      "/callback/:id",
      "/change-email",
      "/change-password",
      "/delete-user/callback",
      "/error",
      "/get-access-token",
      "/link-social",
      "/list-accounts",
      "/list-sessions",
      "/ok",
      "/refresh-token",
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
    }, {
      id: "defer-password-reset-request",
      endpoints: {
        requestPasswordReset: createAuthEndpoint(requestPasswordReset.path, requestPasswordReset.options, async (ctx) => {
          const { email } = ctx.body;
          const { context } = ctx;
          // Better Auth still validates and rate-limits the HTTP request before any account work.
          schedule(async () => {
            try {
              await requestPasswordReset({ body: { email }, context });
            } catch {
              console.error("MyTake password reset request failed");
            }
          });
          return ctx.json({
            status: true,
            message: "If this email exists in our system, check your email for the reset link",
          });
        }),
      },
    }],
  });
}

let auth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  return (auth ??= createAuth());
}
