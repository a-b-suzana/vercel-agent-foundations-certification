/**
 * Admin chat endpoint (admin-only). Requires a valid admin session cookie.
 * The agent itself is wired in a later step; until then this route only
 * enforces access and says the agent is not connected yet.
 */
import { requireAdmin } from "@/lib/admin-guard";

export async function POST() {
  const denied = await requireAdmin();
  if (denied) return denied;

  return Response.json(
    { success: false, error: { code: "NOT_IMPLEMENTED", message: "The admin agent is not connected yet." } },
    { status: 501 },
  );
}
