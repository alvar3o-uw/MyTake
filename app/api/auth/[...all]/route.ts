import { getAuth } from "../../../../lib/auth";

const allowed = new Set([
  "POST /api/auth/sign-up/email",
  "POST /api/auth/sign-in/email",
  "POST /api/auth/sign-out",
  "GET /api/auth/get-session",
]);

function handleAuth(request: Request) {
  const path = new URL(request.url).pathname;
  if (!allowed.has(`${request.method} ${path}`)) {
    return new Response("Not Found", { status: 404 });
  }
  return getAuth().handler(request);
}

export {
  handleAuth as GET, handleAuth as POST, handleAuth as HEAD, handleAuth as OPTIONS,
  handleAuth as PUT, handleAuth as PATCH, handleAuth as DELETE,
};
