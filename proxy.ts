import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { readSession } from "./lib/session";

export async function proxy(request: NextRequest) {
  const sessionCookie = getSessionCookie(request);
  const { pathname } = request.nextUrl;

  if (pathname === "/library" || pathname === "/account") {
    return sessionCookie ? NextResponse.next() : NextResponse.redirect(new URL("/sign-in", request.url));
  }

  if (sessionCookie) {
    const session = await readSession({
      headers: request.headers,
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (session) return NextResponse.redirect(new URL("/library", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/sign-in", "/sign-up", "/library", "/account"],
};
