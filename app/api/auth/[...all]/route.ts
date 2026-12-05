import { getAuth } from "../../../../lib/auth";
import { isMailConfigured } from "../../../../lib/mail";

const requestResetPath = "/api/auth/request-password-reset";
const allowed = new Set([
  "POST /api/auth/sign-up/email",
  "POST /api/auth/sign-in/email",
  "POST /api/auth/sign-out",
  "GET /api/auth/get-session",
  `POST ${requestResetPath}`,
  "POST /api/auth/reset-password",
]);

function handleAuth(request: Request) {
  const path = new URL(request.url).pathname;
  if (!allowed.has(`${request.method} ${path}`)) {
    return new Response("Not Found", { status: 404 });
  }
  if (path === requestResetPath && process.env.NODE_ENV === "production" && !isMailConfigured()) {
    return new Response("Service Unavailable", { status: 503 });
  }
  return getAuth().handler(request);
}

export {
  handleAuth as GET, handleAuth as POST, handleAuth as HEAD, handleAuth as OPTIONS,
  handleAuth as PUT, handleAuth as PATCH, handleAuth as DELETE,
};
