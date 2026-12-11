/**
 * Admin gate shared by `proxy.ts`, the login/logout actions and the admin API
 * route.
 *
 * The password lives in the server-side env var ADMIN_PASSWORD (never in code
 * or git). After login the browser gets a signed, random session cookie (see
 * `lib/admin-session.ts`); the password itself is never stored in a cookie.
 */
export {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_MAX_AGE,
  createAdminSessionValue,
  isValidAdminSession,
  passwordMatches,
} from "./admin-session";
