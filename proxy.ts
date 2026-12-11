import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { ADMIN_COOKIE_NAME, isValidAdminSession } from "@/lib/admin-auth";

/**
 * Gates the admin page and the admin API.
 *  - /admin pages without a valid session redirect to the login page.
 *  - /api/admin/* without a valid session get a 401 JSON error (no redirect,
 *    so an API client sees a clear failure).
 * The admin API route also checks the session itself (defense in depth).
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/admin/login")) {
    return NextResponse.next();
  }

  const session = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
  if (isValidAdminSession(session)) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/admin")) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "Sign in as an admin first." } },
      { status: 401 },
    );
  }

  const url = request.nextUrl.clone();
  url.pathname = "/admin/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*"],
};
