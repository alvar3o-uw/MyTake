import { checkBotId } from "botid/server";
import { authOrigin, getAuth } from "../../../../lib/auth";
import { demoClientIp } from "../../../../lib/demo";
import { demoMethod, demoPath, isDemoEmail, isDemoEnabled } from "../../../../lib/demo-path";
import { isMailConfigured } from "../../../../lib/mail";

const requestResetPath = "/api/auth/request-password-reset";
const deleteUserPath = "/api/auth/delete-user";
const signUpPath = "/api/auth/sign-up/email";
const allowed = new Set([
  `POST ${signUpPath}`,
  "POST /api/auth/sign-in/email",
  "POST /api/auth/sign-out",
  "GET /api/auth/get-session",
  `POST ${requestResetPath}`,
  "POST /api/auth/reset-password",
  "POST /api/auth/change-password",
  `POST ${deleteUserPath}`,
  "POST /api/auth/confirm-email",
  `${demoMethod} ${demoPath}`,
]);

async function handleAuth(request: Request) {
  const path = new URL(request.url).pathname;
  if (!allowed.has(`${request.method} ${path}`)) {
    return new Response("Not Found", { status: 404 });
  }
  if (path === demoPath) {
    if (!isDemoEnabled()) return Response.json({ message: "Not Found" }, { status: 404 });
    const denied = () => Response.json({ message: "Access denied" }, { status: 403 });
    if (request.headers.get("origin") !== authOrigin() || !demoClientIp(request.headers)) return denied();
    try {
      if ((await checkBotId()).isBot) return denied();
    } catch {
      return denied();
    }
  }
  if ((path === requestResetPath || path === signUpPath) && process.env.NODE_ENV === "production" && !isMailConfigured()) {
    const body: { email?: unknown } | null = await request.clone().json().catch(() => null);
    if (typeof body?.email !== "string" || !isDemoEmail(body.email)) {
      return new Response("Service Unavailable", { status: 503 });
    }
  }
  if (path === deleteUserPath) {
    // Better Auth can delete without a password when the session is fresh.
    const body: { password?: unknown } | null = await request.clone().json().catch(() => null);
    if (typeof body?.password !== "string" || body.password.length === 0) {
      return new Response("Password required", { status: 400 });
    }
  }
  return getAuth().handler(request);
}

export {
  handleAuth as GET, handleAuth as POST, handleAuth as HEAD, handleAuth as OPTIONS,
  handleAuth as PUT, handleAuth as PATCH, handleAuth as DELETE,
};
