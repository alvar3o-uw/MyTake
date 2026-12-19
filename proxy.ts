import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { hasOwnedShow } from "./lib/dal";
import { readSession } from "./lib/session";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isShow = pathname.startsWith("/shows/");
  // Server Actions check the session in the action and return their own status.
  if (request.method === "POST" && (pathname === "/library" || isShow)) return NextResponse.next();

  const sessionCookie = getSessionCookie(request);

  if (pathname === "/library" || pathname === "/account") {
    return sessionCookie ? NextResponse.next() : NextResponse.redirect(new URL("/sign-in", request.url));
  }

  const session = sessionCookie && await readSession({
    headers: request.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });
  if (isShow) {
    if (!session) return NextResponse.redirect(new URL("/sign-in", request.url));

    // Cache Components can commit the status before a page's notFound() reaches the response.
    let id = "";
    try {
      id = decodeURIComponent(pathname.slice("/shows/".length));
    } catch {
      // A malformed path cannot identify an entry.
    }
    if (!await hasOwnedShow(session.user.id, id)) {
      // /404 matches no route, so Next renders app/not-found.tsx with a 404 before anything streams.
      return NextResponse.rewrite(new URL("/404", request.url), {
        status: 404,
        headers: { "Cache-Control": "private, no-store" },
      });
    }
    return NextResponse.next();
  }

  if (session) return NextResponse.redirect(new URL("/library", request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/sign-in", "/sign-up", "/library", "/account", "/shows/:id"],
};
