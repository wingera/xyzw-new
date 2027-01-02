import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Env } from "../../config/env.js";
import type { Db } from "../../db/client.js";
import { identity } from "../../http/identity.js";
import type { Sessions } from "../../plugins/auth.js";
import { invalid } from "../../core/errors.js";
import { response, success } from "../../http/response.js";
import { authService } from "./auth.service.js";
import { passwordReset, type Deliver } from "./passwordReset.service.js";

export function authRoutes(
  instance: FastifyInstance,
  db: Db,
  env: Env,
  sessions: Sessions,
  csrf: (req: FastifyRequest, reply: FastifyReply) => c.CsrfTokenResponse,
  deliver?: Deliver,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const auth = authService(db, env, sessions.issue);
  const reset = passwordReset(db, env, sessions.revokeAll, deliver);
  const config = (isPublic = false, max = 10) => ({
    public: isPublic,
    rateLimit: { max, timeWindow: "1 minute" },
  });
  const headers = c.CsrfHeaderSchema.loose();
  app.get(
    "/csrf",
    {
      config: config(true, 60),
      schema: { response: response(c.CsrfTokenResponseSchema) },
    },
    async (req, reply) => success(req, csrf(req, reply)),
  );
  app.get(
    "/me",
    { schema: { response: response(c.AuthUserSchema) } },
    async (req) => success(req, c.AuthUserSchema.parse(identity(req).user)),
  );
  app.post(
    "/register",
    {
      config: config(true, 5),
      schema: {
        headers,
        body: c.RegisterRequestSchema,
        response: response(c.RegisterResponseSchema),
      },
    },
    async (req, reply) => {
      const result = await auth.register(req.body);
      req.actorId = result.user.id;
      result.write(reply);
      return success(req, { user: c.AuthUserSchema.parse(result.user) });
    },
  );
  app.post(
    "/login",
    {
      config: config(true),
      schema: {
        headers,
        body: c.LoginRequestSchema,
        response: response(c.LoginResponseSchema),
      },
    },
    async (req, reply) => {
      const result = await auth.login(req.body);
      req.actorId = result.user.id;
      if ("challenge" in result) return success(req, result.challenge);
      result.write(reply);
      return success(req, {
        status: "authenticated" as const,
        user: c.AuthUserSchema.parse(result.user),
      });
    },
  );
  app.post(
    "/mfa/verify-login",
    {
      config: config(true),
      schema: {
        headers,
        body: c.MfaVerifyLoginRequestSchema,
        response: response(c.MfaVerifyLoginResponseSchema),
      },
    },
    async (req, reply) => {
      const result = auth.verifyLogin(req.body);
      req.actorId = result.user.id;
      result.write(reply);
      return success(req, { user: c.AuthUserSchema.parse(result.user) });
    },
  );
  app.post(
    "/refresh",
    {
      config: config(true, 30),
      schema: { headers, response: response(c.RefreshResponseSchema) },
    },
    async (req, reply) =>
      success(req, {
        user: c.AuthUserSchema.parse(sessions.rotate(req, reply)),
      }),
  );
  for (const all of [false, true]) {
    app.post(
      all ? "/logout-all" : "/logout",
      {
        config: config(!all),
        schema: { headers, response: response(c.LogoutResponseSchema) },
      },
      async (req, reply) => {
        sessions.logout(req, reply, all);
        return success(req, { loggedOut: true as const });
      },
    );
  }
  app.post(
    "/password/reset-request",
    {
      config: config(true, 3),
      schema: {
        headers,
        body: c.PasswordResetRequestSchema,
        response: response(c.PasswordResetResponseSchema),
      },
    },
    async (req) => {
      reset.request(req.body.email, () => req.log.error("重置邮件发送失败"));
      return success(req, { sent: true as const });
    },
  );
  app.post(
    "/password/reset-confirm",
    {
      config: config(true),
      schema: {
        headers,
        body: c.PasswordResetConfirmSchema,
        response: response(c.ResetConfirmResponseSchema),
      },
    },
    async (req) => {
      req.actorId = await reset.confirm(req.body);
      return success(req, { reset: true as const });
    },
  );
  app.post(
    "/mfa/setup",
    {
      config: config(),
      schema: { headers, response: response(c.MfaSetupResponseSchema) },
    },
    async (req) =>
      auth.transaction(() => {
        const { user, session } = sessions.current(req);
        return success(req, auth.mfa.setup(user, session.family));
      }),
  );
  app.post(
    "/mfa/confirm",
    {
      config: config(),
      schema: {
        headers,
        body: c.MfaConfirmSetupRequestSchema,
        response: response(c.MfaConfirmSetupResponseSchema),
      },
    },
    async (req, reply) =>
      auth.transaction(() => {
        const { user, session } = sessions.current(req);
        const data = auth.mfa.enable(user, session.family, req.body.totpCode);
        sessions.revokeAll(user.id);
        sessions.issue(user.id)(reply);
        return success(req, data);
      }),
  );
  app.post(
    "/mfa/disable",
    {
      config: config(),
      schema: {
        headers,
        body: c.MfaDisableRequestSchema,
        response: response(c.MfaDisableResponseSchema),
      },
    },
    async (req, reply) =>
      auth.authenticate(
        identity(req).user.username,
        req.body.password,
        (user) => {
          if (sessions.current(req).user.id !== user.id) throw invalid();
          auth.mfa.disable(user, "totp", req.body.totpCode);
          sessions.revokeAll(user.id);
          sessions.issue(user.id)(reply);
          return success(req, { enabled: false as const });
        },
      ),
  );
  app.post(
    "/mfa/reset",
    {
      config: config(true),
      schema: {
        headers,
        body: c.MfaResetRequestSchema,
        response: response(c.ResetConfirmResponseSchema),
      },
    },
    async (req) =>
      auth.authenticate(req.body.identifier, req.body.password, (user) => {
        req.actorId = user.id;
        auth.mfa.disable(user, "recovery_code", req.body.recoveryCode);
        sessions.revokeAll(user.id);
        return success(req, { reset: true as const });
      }),
  );
}
