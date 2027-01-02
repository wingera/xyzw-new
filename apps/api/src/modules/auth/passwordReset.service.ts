import { randomInt } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createTransport } from "nodemailer";
import type { PasswordResetConfirm } from "@xyzw/contracts";
import type { Env } from "../../config/env.js";
import type { Db } from "../../db/client.js";
import { resets, users } from "../../db/schema/auth.js";
import { iso, type Sessions } from "../../plugins/auth.js";
import { ApiError, invalid } from "../../plugins/errorHandler.js";
import { digest, equal, hashPassword } from "../../infrastructure/crypto.js";

export type Deliver = (email: string, code: string) => Promise<void>;
export function smtp(env: Env): Deliver | undefined {
  if (!env.SMTP_URL || !env.SMTP_FROM) return;
  const transport = createTransport(env.SMTP_URL);
  return async (to, code) => {
    await transport.sendMail({
      from: env.SMTP_FROM,
      to,
      subject: "XYZW 密码重置",
      text: "验证码 " + code + "，10 分钟内有效。",
    });
  };
}

export function passwordReset(
  db: Db,
  env: Env,
  sessions: Sessions,
  deliver?: Deliver,
) {
  const codeHash = (id: string, code: string) =>
    digest(env.JWT_REFRESH_SECRET, "reset:" + id + ":" + code);
  const find = (email: string) =>
    db.select().from(users).where(eq(users.email, email.toLowerCase())).get();
  function request(email: string, onFailure: () => void) {
    if (!deliver) throw new ApiError(503, "INTERNAL_ERROR", "邮件服务尚未配置");
    const user = find(email);
    if (!user) return;
    const code = String(randomInt(10000000, 100000000));
    const values = {
      digest: codeHash(user.id, code),
      expiresAt: iso(Date.now() + 600000),
      attempts: 0,
    };
    db.insert(resets)
      .values({ userId: user.id, ...values })
      .onConflictDoUpdate({ target: resets.userId, set: values })
      .run();
    // Do not expose the existence of an account through SMTP latency or errors.
    void Promise.resolve()
      .then(() => deliver(user.email, code))
      .catch(() => {
        onFailure();
        if (!db.$client.open) return;
        db.delete(resets)
          .where(
            and(eq(resets.userId, user.id), eq(resets.digest, values.digest)),
          )
          .run();
      });
  }
  async function confirm(body: PasswordResetConfirm) {
    const user = find(body.email);
    if (!user) throw invalid();
    const code = codeHash(user.id, body.code);
    const allowed = db.transaction(
      () => {
        const row = db
          .select()
          .from(resets)
          .where(eq(resets.userId, user.id))
          .get();
        if (!row || row.expiresAt <= iso() || row.attempts >= 5) return false;
        if (equal(row.digest, code)) return true;
        db.update(resets)
          .set({ attempts: row.attempts + 1 })
          .where(eq(resets.userId, user.id))
          .run();
        return false;
      },
      { behavior: "immediate" },
    );
    if (!allowed) throw invalid();
    const passwordHash = await hashPassword(body.newPassword);
    db.transaction(
      () => {
        const row = db
          .select()
          .from(resets)
          .where(eq(resets.userId, user.id))
          .get();
        if (
          !row ||
          row.expiresAt <= iso() ||
          row.attempts >= 5 ||
          !equal(row.digest, code)
        )
          throw invalid();
        db.delete(resets).where(eq(resets.userId, user.id)).run();
        db.update(users)
          .set({ passwordHash })
          .where(eq(users.id, user.id))
          .run();
        sessions.revokeAll(user.id);
      },
      { behavior: "immediate" },
    );
    return user.id;
  }
  return { request, confirm };
}
