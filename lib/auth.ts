import "server-only";

import { createHmac } from "node:crypto";
import type { GenericEndpointContext } from "@better-auth/core";
import { getCurrentAdapter, runWithAdapter, runWithTransaction } from "@better-auth/core/context";
import { BASE_ERROR_CODES, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  APIError, changePassword, createAuthEndpoint, createAuthMiddleware, deleteUser, getSessionFromCtx, requestPasswordReset,
  resetPassword, setShouldSkipSessionRefresh, signInEmail, signUpEmail, verifyEmail,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { verifyJWT } from "better-auth/crypto";
import { parseUserOutput } from "better-auth/db";
import { DrizzleQueryError, eq, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "./db";
import { databaseErrorCode } from "./db/errors";
import * as schema from "./db/schema";
import { inTransaction } from "./db/transaction";
import { admitDemo, demoCanAct, demoClientIp, readDemoDeadline } from "./demo";
import { demoEndpoint, demoMethod, isDemoEmail } from "./demo-path";
import { sendAccountExistsEmail, sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail } from "./mail";
import { countAccountOperation } from "./rate-limit";

const RESET_WINDOW_SECONDS = 3_600;
const adapterConfig = { provider: "pg", schema } as const;
const signUp = signUpEmail();
const signIn = signInEmail();
type Scheduler = (task: () => Promise<void>) => void;
type MailRecipient = { email: string } & Record<string, unknown>;

export function authOrigin(baseURL = process.env.BETTER_AUTH_URL) {
  return baseURL && new URL(baseURL).origin;
}

function demoDeadline(user: Record<string, unknown> | null | undefined) {
  return user?.demoExpiresAt instanceof Date ? user.demoExpiresAt : null;
}

async function sessionDemoDeadline(userId: string, ctx: GenericEndpointContext | null) {
  if (ctx) return demoDeadline(await ctx.context.internalAdapter.findUserById(userId));
  // Cap demo sessions even if Better Auth creates one outside an endpoint context.
  return readDemoDeadline(getDb(), userId);
}

function isDemoAccount(user: MailRecipient) {
  return !!demoDeadline(user) || isDemoEmail(user.email);
}

function demoAccountForbidden() {
  return new APIError("FORBIDDEN", { message: "This action is unavailable for demo accounts" });
}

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

  function scheduleEmail(user: MailRecipient, send: () => Promise<void>) {
    if (!isDemoAccount(user)) schedule(send);
  }

  function scheduleAccountEmail(
    user: MailRecipient & { id: string },
    operation: "confirm-email" | "password-change",
    send: () => Promise<void>,
  ) {
    scheduleEmail(user, async () => {
      let count: number;
      try {
        ({ count } = await countAccountOperation(user.id, operation, 3_600_000));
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
    hooks: {
      after: createAuthMiddleware(async ({ path, context }) => {
        const error = context.returned;
        if (path === signIn.path && error instanceof APIError && error.body?.code === BASE_ERROR_CODES.EMAIL_NOT_VERIFIED.code) {
          // Dispatch keeps the endpoint status when a hook throws a replacement error.
          const refusal = APIError.from("UNAUTHORIZED", BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD);
          return Response.json(refusal.body, { status: refusal.statusCode, statusText: refusal.status.toString() });
        }
      }),
    },
    trustedOrigins: [authOrigin(baseURL)!],
    database: drizzleAdapter(getDb(), { ...adapterConfig, transaction: true }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      async onExistingUserSignUp({ user }) {
        scheduleAccountEmail(user, "confirm-email", () => sendAccountExistsEmail(
          user.email, new URL("/sign-in", baseURL).href, new URL("/forgot-password", baseURL).href,
        ));
      },
      resetPasswordTokenExpiresIn: RESET_WINDOW_SECONDS,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        const url = new URL("/reset-password", baseURL);
        url.hash = new URLSearchParams({ token }).toString();
        scheduleEmail(user, () => sendPasswordResetEmail(user.email, url.href));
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
        scheduleEmail(user, () => sendPasswordChangedEmail(user.email, changedAt));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 3_600,
      async sendVerificationEmail({ user, token }) {
        scheduleAccountEmail(user, "confirm-email", () => {
          const url = new URL("/confirm-email", baseURL);
          url.hash = new URLSearchParams({ token }).toString();
          return sendVerificationEmail(user.email, url.href);
        });
      },
    },
    user: {
      additionalFields: {
        demoExpiresAt: { type: "date", required: false, input: false },
      },
      deleteUser: {
        enabled: true,
        async beforeDelete(user) {
          await getDb().delete(schema.verification).where(eq(schema.verification.value, user.id));
        },
      },
    },
    verification: { storeIdentifier: "hashed" },
    databaseHooks: {
      session: {
        create: {
          async before(session, ctx) {
            const deadline = await sessionDemoDeadline(session.userId, ctx);
            if (!deadline) return;
            if (!demoCanAct(deadline)) return false;
            return { data: { expiresAt: session.expiresAt < deadline ? session.expiresAt : deadline, ipAddress: "" } };
          },
        },
        update: {
          async before(_session, ctx) {
            if (demoDeadline(ctx?.context.session?.user)) return false;
          },
        },
      },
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
        [demoEndpoint]: false,
        "/sign-up/email": { window: 3600, max: 10 },
        "/request-password-reset": { window: 60, max: 10 },
        "/change-password": { window: 60, max: 5 },
        "/confirm-email": { window: 60, max: 5 },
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
      id: "demo",
      hooks: {
        before: [{
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const { context, path, body } = ctx;
            if (path === signIn.path && typeof body?.email === "string" && isDemoEmail(body.email)) {
              throw demoAccountForbidden();
            }
            if (path === deleteUser.path) {
              const active = await getSessionFromCtx(ctx, { disableRefresh: true });
              if (active && isDemoAccount(active.user)) throw demoAccountForbidden();
            }
            const { findSession, findUserByEmail, findUserById } = context.internalAdapter;
            return { context: { context: { internalAdapter: {
              async findUserByEmail(...args: Parameters<typeof findUserByEmail>) {
                const result = await findUserByEmail(...args);
                if (result && isDemoAccount(result.user)) {
                  if (path === signIn.path) throw demoAccountForbidden();
                  if (path === requestPasswordReset.path) return null;
                }
                return result;
              },
              async findUserById(id: string) {
                const user = await findUserById(id);
                if (path === resetPassword.path && user && isDemoAccount(user)) throw demoAccountForbidden();
                return user;
              },
              async findSession(token: string) {
                const active = await findSession(token);
                const deadline = demoDeadline(active?.user);
                if (!deadline || !active) return active;
                if (!demoCanAct(deadline) || active.session.expiresAt <= new Date()) return null;
                // Better Auth treats a cancelled refresh as a failed session lookup.
                await setShouldSkipSessionRefresh(true);
                return active;
              },
            } } } };
          }),
        }],
      },
      endpoints: {
        startDemo: createAuthEndpoint(demoEndpoint, {
          method: demoMethod,
          requireHeaders: true,
          disableBody: true,
        }, async (ctx) => {
          const { context, headers } = ctx;
          const redirect = { redirectTo: "/library" };
          const ip = demoClientIp(headers);
          if (!ip) {
            ctx.setStatus(403);
            return ctx.json({ message: "Access denied" });
          }
          try {
            const token = await ctx.getSignedCookie(context.authCookies.sessionToken.name, secret);
            const active = token && await context.internalAdapter.findSession(token);
            if (active && active.session.expiresAt > new Date()) return ctx.json(redirect);

            const ipDigest = createHmac("sha256", secret).update(ip).digest("hex");
            const result = await inTransaction(getDb(), async (tx) => {
              const admission = await admitDemo(tx, ipDigest);
              if (admission.status !== 200) return admission;
              const { demo } = admission;
              const session = await runWithAdapter(drizzleAdapter(tx, adapterConfig)(context.options),
                () => context.internalAdapter.createSession(demo.id));
              if (!session) throw new Error("Demo session creation failed");
              return { ...admission, session };
            });

            if (result.status === 429) ctx.setHeader("Retry-After", String(result.retryAfter));
            if (result.status !== 200) {
              ctx.setStatus(result.status);
              return ctx.json({ message: result.message });
            }

            await setSessionCookie(ctx, { session: result.session, user: result.demo }, false, {
              maxAge: Math.max(0, Math.floor((result.session.expiresAt.getTime() - Date.now()) / 1000)),
            });
            return ctx.json(redirect);
          } catch (error) {
            context.logger.error("MyTake demo start failed", error);
            ctx.setStatus(500);
            return ctx.json({ message: "Couldn't start the demo, try again" });
          }
        }),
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

          if (!isDemoEmail(body.email)) {
            schedule(async () => {
              try {
                await signUp({ body, context });
              } catch (error) {
                context.logger.error("MyTake sign-up failed", error);
              }
            });
          }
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
          if (!isDemoEmail(email)) {
            schedule(async () => {
              try {
                await requestPasswordReset({ body: { email }, context });
              } catch (error) {
                context.logger.error("MyTake password reset request failed", error);
              }
            });
          }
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
          if (isDemoAccount(user)) throw demoAccountForbidden();
          const { internalAdapter, password } = context;
          const { minPasswordLength, maxPasswordLength } = password.config;
          if (newPassword.length < minPasswordLength) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.PASSWORD_TOO_SHORT);
          if (newPassword.length > maxPasswordLength) {
            throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.PASSWORD_TOO_LONG);
          }
          if (currentPassword.length > maxPasswordLength) throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.INVALID_PASSWORD);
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
            await (await getCurrentAdapter(context.adapter)).deleteMany({
              model: "verification", where: [{ field: "value", value: user.id }],
            });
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
            scheduleAccountEmail(user, "password-change", () => sendPasswordChangedEmail(email, changedAt, "change"));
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
          body: z.object({ token: z.string().min(1), password: z.string().min(1) }),
        }, async (ctx) => {
          const { token, password: candidate } = ctx.body;
          const { internalAdapter, password, secret } = ctx.context;
          const payload = await verifyJWT<{ email?: string; userId?: string }>(token, secret);
          // Leave link errors and repeat confirmations to verifyEmail.
          if (payload?.email) {
            const user = (await internalAdapter.findUserByEmail(payload.email))?.user;
            if (user && !user.emailVerified && (!payload.userId || payload.userId === user.id)) {
              const account = await internalAdapter.findCredentialAccount(user.id);
              if (candidate.length > password.config.maxPasswordLength || !account?.password ||
                !await password.verify({ hash: account.password, password: candidate })) {
                throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.INVALID_PASSWORD);
              }
            }
          }
          const { headers } = await verifyEmail({
            query: { token },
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
