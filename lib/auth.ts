import "server-only";

import { runWithTransaction } from "@better-auth/core/context";
import { BASE_ERROR_CODES, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  APIError, changePassword, createAuthEndpoint, createAuthMiddleware, requestPasswordReset,
  setShouldSkipSessionRefresh, signUpEmail, verifyEmail,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { parseUserOutput } from "better-auth/db";
import { DrizzleQueryError, eq, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "./db";
import { databaseErrorCode } from "./db/errors";
import * as schema from "./db/schema";
import { inTransaction } from "./db/transaction";
import { sendAccountExistsEmail, sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail } from "./mail";
import { countAccountOperation } from "./rate-limit";

const RESET_WINDOW_SECONDS = 3_600;
const adapterConfig = { provider: "pg", schema } as const;
const signUp = signUpEmail();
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
    const code = error instanceof DrizzleQueryError ? databaseErrorCode(error) : errorCode(error) ?? errorCode(error.cause);
    return code ? `${error.name} ${code}` : error.name;
  });
  console[level]([`[Better Auth] ${level} ${safeMessage}`, ...errors].join(" "));
}

export function createAuth(schedule: Scheduler = after) {
  const { BETTER_AUTH_URL: baseURL, BETTER_AUTH_SECRET: secret } = process.env;
  if (!baseURL || !secret) throw new Error("BETTER_AUTH_URL and BETTER_AUTH_SECRET are required");

  function scheduleAccountEmail(userId: string, send: () => Promise<void>) {
    schedule(async () => {
      let count: number;
      try {
        ({ count } = await countAccountOperation(userId, "confirm-email", 3_600_000));
      } catch {
        console.error("MyTake account email rate limit failed");
        return;
      }
      if (count <= 3) await send();
    });
  }

  const auth = betterAuth({
    baseURL,
    secret,
    logger: { log: logAuth },
    // Better Call logs uncaught errors directly unless they propagate to our handler.
    onAPIError: { throw: true },
    trustedOrigins: [new URL(baseURL).origin],
    database: drizzleAdapter(getDb(), { ...adapterConfig, transaction: true }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      async onExistingUserSignUp({ user }) {
        scheduleAccountEmail(user.id, () => sendAccountExistsEmail(
          user.email, new URL("/sign-in", baseURL).href, new URL("/forgot-password", baseURL).href,
        ));
      },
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
        scheduleAccountEmail(user.id, () => {
          const url = new URL("/confirm-email", baseURL);
          url.hash = new URLSearchParams({ token }).toString();
          return sendVerificationEmail(user.email, url.href);
        });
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
        "/sign-up/email": { window: 3600, max: 10 },
        "/request-password-reset": { window: 60, max: 10 },
        "/change-password": { window: 60, max: 5 },
        "/delete-user": { window: 60, max: 5 },
      },
    },
    disabledPaths: [
      "/account-info",
      "/callback/:id",
      "/change-email",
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
      id: "defer-email-sign-up",
      endpoints: {
        signUpEmail: createAuthEndpoint(signUp.path, {
          ...signUp.options,
          onValidationError({ issues }) {
            // The body schema rejects these fields before the handler runs.
            if (issues.some(({ path }) => path?.[0] === "email")) {
              throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.INVALID_EMAIL);
            }
            if (issues.some(({ path }) => path?.[0] === "password")) {
              throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.INVALID_PASSWORD);
            }
          },
        }, async ({ body, context, json }) => {
          const { minPasswordLength, maxPasswordLength } = context.password.config;
          if (body.password.length < minPasswordLength) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.PASSWORD_TOO_SHORT);
          if (body.password.length > maxPasswordLength) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.PASSWORD_TOO_LONG);

          schedule(async () => {
            try {
              await signUp({ body, context });
            } catch (error) {
              context.logger.error("MyTake sign-up failed", error);
            }
          });
          return json({ status: true });
        }),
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
      id: "change-password",
      endpoints: {
        changePassword: createAuthEndpoint(changePassword.path, {
          ...changePassword.options,
          use: [
            createAuthMiddleware(async () => { await setShouldSkipSessionRefresh(true); }),
            ...changePassword.options.use,
          ],
        }, async (ctx) => {
          const { context, body: { currentPassword, newPassword } } = ctx;
          const { user, session } = context.session;
          const { internalAdapter, password } = context;
          const { minPasswordLength, maxPasswordLength } = password.config;
          if (newPassword.length < minPasswordLength) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.PASSWORD_TOO_SHORT);
          if (newPassword.length > maxPasswordLength || currentPassword.length > maxPasswordLength) {
            throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.PASSWORD_TOO_LONG);
          }
          const passwordHash = await password.hash(newPassword);

          // Give Better Auth's helpers the same transaction that owns the per-user lock.
          const adapter: typeof context.adapter = {
            ...context.adapter,
            transaction: (work) => inTransaction(getDb(), async (tx) => {
              await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`change-password:${user.id}`}, 0))`);
              return work(drizzleAdapter(tx, adapterConfig)(context.options));
            }),
          };
          const replacement = await runWithTransaction(adapter, async () => {
            const account = await internalAdapter.findCredentialAccount(user.id);
            if (!account?.password) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.CREDENTIAL_ACCOUNT_NOT_FOUND);
            if (!await password.verify({ hash: account.password, password: currentPassword })) {
              throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.INVALID_PASSWORD);
            }
            // A request can lose its session while waiting for the lock.
            const active = await internalAdapter.findSession(session.token);
            if (!active || active.session.expiresAt <= new Date()) {
              throw APIError.from("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "Unauthorized" });
            }

            await internalAdapter.updateAccount(account.id, { password: passwordHash });
            await internalAdapter.deleteUserSessions(user.id);
            const created = await internalAdapter.createSession(user.id, undefined, undefined, undefined, {
              deferSecondaryStorageWrites: true,
            });
            if (!created) throw APIError.from("INTERNAL_SERVER_ERROR", BASE_ERROR_CODES.FAILED_TO_GET_SESSION);
            return created;
          });

          await setSessionCookie(ctx, { session: replacement, user });
          const { email } = user;
          const changedAt = new Date();
          try {
            schedule(() => sendPasswordChangedEmail(email, changedAt, "change"));
          } catch {
            console.error("MyTake password change notice scheduling failed");
          }
          return ctx.json({ token: replacement.token, user: parseUserOutput(context.options, user) });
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
