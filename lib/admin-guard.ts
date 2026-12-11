/**
 * Server-side guard for admin API routes. The proxy already blocks
 * unauthenticated requests; routes call this too, so a mistake in the proxy
 * matcher can never expose an admin capability.
 */
import { cookies } from "next/headers";
import { ADMIN_COOKIE_NAME, isValidAdminSession } from "@/lib/admin-auth";

export async function requireAdmin(): Promise<Response | null> {
  const store = await cookies();
  if (isValidAdminSession(store.get(ADMIN_COOKIE_NAME)?.value)) return null;
  return Response.json(
    { success: false, error: { code: "UNAUTHORIZED", message: "Sign in as an admin first." } },
    { status: 401 },
  );
}
