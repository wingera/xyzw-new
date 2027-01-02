import { accountRateLimit } from "../http/rateLimit.js";

export function h5RequestConfig(max = 12) {
  return { ...accountRateLimit(max), recheckAfterBody: true, auditRead: true };
}
export function h5Cookie(secure: boolean) {
  return { httpOnly: true, sameSite: "lax" as const, secure, path: "/api/h5" };
}
