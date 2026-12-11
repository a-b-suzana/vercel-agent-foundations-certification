/**
 * Admin session cookie: a random id plus an HMAC signature, so the server can
 * verify it on any instance without storing sessions and without ever putting
 * the admin password in the cookie.
 *
 * Cookie value format: `<sessionId>.<signature>` (both base64url).
 *
 * Server-only: imports node:crypto. Never import this from a client component.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ADMIN_COOKIE_NAME = "admin_session";
export const ADMIN_SESSION_MAX_AGE = 60 * 60 * 8; // 8 hours

function signingKey(): string {
  const configured = process.env.ADMIN_SESSION_SECRET?.trim();
  if (configured) return configured;
  // No secret set (local development only). Derive a key from the server-side
  // password so signing still works. Production should set ADMIN_SESSION_SECRET.
  const password = process.env.ADMIN_PASSWORD?.trim();
  if (!password) {
    throw new Error("Set ADMIN_SESSION_SECRET (or ADMIN_PASSWORD for local development).");
  }
  return `derived:${password}`;
}

function sign(sessionId: string): string {
  return createHmac("sha256", signingKey()).update(sessionId).digest("base64url");
}

export function createAdminSessionValue(): string {
  const id = randomBytes(24).toString("base64url");
  return `${id}.${sign(id)}`;
}

export function isValidAdminSession(value: string | undefined): boolean {
  if (!value) return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;
  const id = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(id));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Constant-time password check against the server-side password. */
export function passwordMatches(candidate: string): boolean {
  const expected = process.env.ADMIN_PASSWORD?.trim() ?? "";
  if (!expected) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
