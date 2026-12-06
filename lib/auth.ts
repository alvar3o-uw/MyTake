import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint, requestPasswordReset, verifyEmail } from "better-auth/api";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "./db";
import * as schema from "./db/schema";
import { sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail } from "./mail";
import { countAccountOperation } from "./rate-limit";

const RESET_WINDOW_SECONDS = 3_600;
type Scheduler = (task: () => Promise<void>) => void;

function errorCode(error: unknown) {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  if (error instanceof APIError) return error.body?.code;
}

function logAuth(level: "debug" | "info" | "warn" | "error", message: unknown, ...args: unknown[]) {
  const safeMessage = (typeof message === "string" ? message : "")
    .replace(/^Sign-up attempt for existing email: [\s\S]+$/, "Sign-up attempt for existing email")
    .replace(/^(Invalid (?:origin|callbackURL|redirectURL|errorCallbackURL|newUserCallbackURL): )[\s\S]+$/, "$1[url]")
    .replace(/(?:\b[a-z][a-z\d+.-]*:|\/\/)\S+/gi, "[url]");
  const errors = [message, ...args].filter((arg) => arg instanceof Error).map((error) => {
    const code = errorCode(error) ?? errorCode(error.cause);
    return code ? `${error.name} ${code}` : error.name;
  });
  console[level]([`[Better Auth] ${level} ${safeMessage}`, ...errors].join(" "));
}

export function createAuth(schedule: Scheduler = after) {
  const { BETTER_AUTH_URL: baseURL, BETTER_AUTH_SECRET: secret } = process.env;
  if (!baseURL || !secret) throw new Error("BETTER_AUTH_URL and BETTER_AUTH_SECRET are required");

  const auth = betterAuth({
    baseURL,
    secret,
    logger: { log: logAuth },
    // Better Call logs uncaught errors directly unless they propagate to our handler.
    onAPIError: { throw: true },
    trustedOrigins: [new URL(baseURL).origin],
    database: drizzleAdapter(getDb(), { provider: "pg", schema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      resetPasswordTokenExpiresIn: RESET_WINDOW_SECONDS,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        const url = new URL("/reset-password", baseURL);
        url.hash = new URLSearchParams({ token }).toString();
        schedule(() => sendPasswordResetEmail(user.email, url.href));
      },
      async onPasswordReset({ user }) {
        const changedAt = new Date();
        if (!user.emailVerified) {
          try {
            await getDb().update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
          } catch {
            console.error("MyTake password reset email verification failed");
          }
        }
        try {
          await getDb().delete(schema.verification).where(eq(schema.verification.value, user.id));
        } catch {
          console.error("MyTake password reset verification cleanup failed");
        }
        schedule(() => sendPasswordChangedEmail(user.email, changedAt));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 3_600,
      async sendVerificationEmail({ user, token }) {
        const url = new URL("/confirm-email", baseURL);
        url.hash = new URLSearchParams({ token }).toString();
        schedule(() => sendVerificationEmail(user.email, url.href));
      },
    },
    user: {
      deleteUser: {
        enabled: true,
        async beforeDelete(user) {
          await getDb().delete(schema.verification).where(eq(schema.verification.value, user.id));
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
            } catch (error) {
              context.logger.error("MyTake password reset request failed", error);
            }
          });
          return ctx.json({
            status: true,
            message: "If this email exists in our system, check your email for the reset link",
          });
        }),
      },
    }, {
      id: "confirm-email",
      endpoints: {
        confirmEmail: createAuthEndpoint("/confirm-email", {
          method: "POST",
          body: z.object({ token: z.string().min(1) }),
        }, async (ctx) => {
          const { headers } = await verifyEmail({
            query: { token: ctx.body.token },
            context: ctx.context,
            request: ctx.request,
            headers: ctx.headers,
            returnHeaders: true,
          });
          const cookies = headers.getSetCookie();
          const sessionCookie = ctx.context.authCookies.sessionToken.name;
          for (const cookie of cookies) ctx.responseHeaders.append("set-cookie", cookie);
          // Better Auth returns the same JSON for new and previously confirmed emails.
          return ctx.json({
            status: cookies.some((cookie) => cookie.startsWith(`${sessionCookie}=`)) ? "confirmed" : "already-confirmed",
          });
        }),
      },
    }],
  });

  async function handler(request: Request) {
    try {
      return await auth.handler(request);
    } catch (error) {
      logAuth("error", "INTERNAL_SERVER_ERROR", error);
      return new Response(null, { status: 500, statusText: "Internal Server Error" });
    }
  }

  return { ...auth, handler, fetch: handler };
}

let auth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  return (auth ??= createAuth());
}
