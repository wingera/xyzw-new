import { randomBytes } from "node:crypto";
import { Socket } from "node:net";
import { WebSocket } from "ws";
import { once } from "node:events";
import { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  ApiErrorBodySchema,
  CsrfTokenResponseSchema,
  RoleSettingsSchema,
  type UpdateRoleSettingsRequest,
} from "@xyzw/contracts";
import { buildApp } from "../app.js";
import { readEnv } from "../config/env.js";
import { openDatabase, type Db } from "../db/client.js";
import { generate } from "../modules/admin/accessCodes.js";
import type { Deliver } from "../modules/auth/passwordReset.service.js";
export const key = () => randomBytes(32).toString("hex");
export const env = () => ({
  NODE_ENV: "test",
  DB_PATH: ":memory:",
  LOG_LEVEL: "silent",
  CORS_ORIGINS: "http://localhost:5173",
  JWT_ACCESS_SECRET: key(),
  JWT_REFRESH_SECRET: key(),
  TOKEN_ENCRYPTION_KEY: key(),
  CSRF_SECRET: key(),
  // Proxy-mode tests opt out of the built-in WeChat scan chain.
  WECHAT_DIRECT_SCAN: "false",
});
export const account = () => ({
  username: "Tester",
  email: "tester@example.org",
  password: key() + "a1",
});
export function issueInvite(db: Db, secret: string) {
  return generate(db, secret, { type: "invite", count: 1 })[0]!.code;
}
export function fixture(
  t: TestContext,
  deliver?: Deliver,
  options: Parameters<typeof buildApp>[0] = {},
  beforeReady?: (app: ReturnType<typeof buildApp>) => void,
) {
  const source = options.env ?? env();
  const config = readEnv(source);
  const db = options.db ?? openDatabase(config.DB_PATH);
  const app = buildApp({
    wait: async () => {},
    deliver,
    ...options,
    env: source,
    db,
  });
  beforeReady?.(app);
  let address: string | undefined;
  t.after(() => app.close());
  return async () => {
    const cookies: Record<string, string> = {};
    const res = await app.inject({ url: "/api/v1/auth/csrf" });
    assert.equal(res.statusCode, 200);
    const token = CsrfTokenResponseSchema.parse(res.json().data).csrfToken;
    for (const cookie of res.cookies) cookies[cookie.name] = cookie.value;
    async function call(
      path: string,
      status = 200,
      payload?: object,
      method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT" = "POST",
    ) {
      const url =
        "/api/v1/" + (path.startsWith("/") ? path.slice(1) : "auth/" + path);
      // The register shortcut provisions a one-use invite for test accounts.
      // Use /auth/register to send the original payload for validation tests.
      if (path === "register" && payload && !("inviteCode" in payload)) {
        payload = {
          ...payload,
          inviteCode: issueInvite(db, config.JWT_REFRESH_SECRET),
        };
      }
      const r = await app.inject({
        url,
        method,
        payload,
        cookies: { ...cookies },
        headers: { "x-csrf-token": token, origin: "http://localhost:5173" },
      });
      assert.equal(r.statusCode, status, path + " returned " + r.statusCode);
      for (const cookie of r.cookies) cookies[cookie.name] = cookie.value;
      if (status >= 400) return ApiErrorBodySchema.parse(r.json()).error;
      return r.json<{ data: unknown }>().data;
    }
    async function connect(
      origin = "http://localhost:5173",
      path = "/ws",
      inject = false,
    ) {
      const cookie = Object.entries(cookies)
        .map(([name, value]) => name + "=" + value)
        .join("; ");
      if (inject) {
        // injectWS does not supply the peer address used by the IP rate limiter.
        const socket = new Socket();
        Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
        t.after(() => {
          socket.destroy();
        });
        return app.injectWS(path, { headers: { cookie, origin }, socket });
      }
      address ??= await app.listen({ port: 0, host: "127.0.0.1" });
      const socket = new WebSocket(address.replace(/^http:/, "ws:") + path, {
        headers: { cookie, origin },
      });
      await once(socket, "open");
      t.after(() => socket.terminate());
      return socket;
    }
    async function saveSettings(
      path: string,
      patch: Omit<UpdateRoleSettingsRequest, "expectedUpdatedAt">,
    ) {
      const current = RoleSettingsSchema.parse(
        await call(path, 200, undefined, "GET"),
      );
      return call(
        path, 200, { ...patch, expectedUpdatedAt: current.updatedAt }, "PUT",
      );
    }
    return { app, call, cookies, token, connect, saveSettings };
  };
}
